import { describe, it, expect } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGrokArgs, createGrokRunner, GrokStreamParser, grokEnv } from "../server/grok.ts";
import type { AssistantEvent } from "../server/assistant.ts";

describe("buildGrokArgs", () => {
  it("always runs in the strict sandbox with file tools only, no memory or subagents", () => {
    const args = buildGrokArgs({ prompt: "hi", web: false });
    expect(args.slice(0, 2)).toEqual(["-p", "hi"]);
    expect(args[args.indexOf("--sandbox") + 1]).toBe("strict");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob,Write,Edit");
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args).toEqual(expect.arrayContaining(["--always-approve", "--no-memory", "--no-subagents", "--disable-web-search"]));
    expect(args[args.indexOf("--rules") + 1]).toMatch(/Obsidian vault/);
    expect(args).not.toContain("--resume");
  });

  it("keeps web tools when allowed, and passes model and session", () => {
    const args = buildGrokArgs({ prompt: "hi", web: true, model: "grok-4.6", sessionId: "s1" });
    expect(args).not.toContain("--disable-web-search");
    expect(args[args.indexOf("-m") + 1]).toBe("grok-4.6");
    expect(args[args.indexOf("--resume") + 1]).toBe("s1");
  });
});

describe("grokEnv", () => {
  it("switches off every Claude, Codex and Cursor compatibility import", () => {
    const env = grokEnv();
    for (const vendor of ["CLAUDE", "CODEX", "CURSOR"]) {
      for (const kind of ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS", "SESSIONS"]) {
        expect(env[`GROK_${vendor}_${kind}_ENABLED`]).toBe("0");
      }
    }
  });
});

describe("GrokStreamParser", () => {
  const line = (o: unknown) => JSON.stringify(o) + "\n";
  const started = (call: unknown) => line({ type: "tool_call", subtype: "started", call_id: "c", tool_call: call });
  const completed = (call: unknown) => line({ type: "tool_call", subtype: "completed", call_id: "c", tool_call: call });

  it("maps session, text, tool calls, written files and the result", () => {
    const events: AssistantEvent[] = [];
    const parser = new GrokStreamParser((e) => events.push(e), "/vault");
    parser.push(line({ type: "system", subtype: "init", session_id: "s1", model: "grok-4.7" }));
    parser.push(line({ type: "thinking", subtype: "delta", text: "hmm" }));
    parser.push(line({ type: "assistant", message: { content: [{ type: "text", text: "I'll " }] } }));
    parser.push(line({ type: "assistant", message: { content: [{ type: "text", text: "check." }] } }));
    parser.push(started({ function: { name: "glob", arguments: '{"target_directory":"*.md"}' } }));
    parser.push(started({ readToolCall: { args: { path: "/vault/Bread.md" } } }));
    const write = { function: { name: "write", arguments: '{"file_path":"/vault/New.md","content":"x"}' } };
    parser.push(started(write));
    parser.push(completed({ function: { ...write.function, result: { success: {} } } }));
    const edit = { function: { name: "search_replace", arguments: '{"file_path":"/vault/Bread.md","old_string":"a","new_string":"b"}' } };
    parser.push(started(edit));
    parser.push(completed({ function: { ...edit.function, result: { error: [{ type: "content" }] } } }));
    parser.push(line({ type: "result", subtype: "success", is_error: false, session_id: "s1", result: "done" }));
    parser.end();

    expect(events).toEqual([
      { type: "session", sessionId: "s1" },
      { type: "text", text: "I'll " },
      { type: "text", text: "check." },
      { type: "tool", name: "Glob", detail: "*.md" },
      { type: "tool", name: "Read", detail: "Bread.md" },
      { type: "tool", name: "Write", detail: "New.md" },
      { type: "tool", name: "Edit", detail: "Bread.md" },
      { type: "done", sessionId: "s1", isError: false, changedFiles: ["New.md"] },
    ]);
  });

  it("reports a failed result's message", () => {
    const events: AssistantEvent[] = [];
    const parser = new GrokStreamParser((e) => events.push(e), "/vault");
    parser.push(line({ type: "result", subtype: "error", is_error: true, session_id: "s", result: "Not logged in" }));
    expect(events).toEqual([
      { type: "error", message: "Not logged in" },
      { type: "done", sessionId: "s", isError: true, changedFiles: [] },
    ]);
  });
});

describe("createGrokRunner", () => {
  it("runs the CLI in the vault with compatibility imports off", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ks-grok-"));
    const bin = join(dir, "fake-grok");
    await writeFile(
      bin,
      `#!/bin/sh\necho '{"type":"system","subtype":"init","session_id":"s"}'\necho '{"type":"result","is_error":true,"session_id":"s","result":"skills='"$GROK_CLAUDE_SKILLS_ENABLED"'"}'\n`,
      { mode: 0o755 },
    );
    const events: AssistantEvent[] = [];
    await createGrokRunner(dir, { bin })({ mode: "ask", prompt: "hi" }, (e) => events.push(e), new AbortController().signal);
    // The fake CLI reports the compatibility switch it received.
    expect(events).toEqual([
      { type: "session", sessionId: "s" },
      { type: "error", message: "skills=0" },
      { type: "done", sessionId: "s", isError: true, changedFiles: [] },
    ]);
    await rm(dir, { recursive: true, force: true });
  });

  it("passes each raw output line to an optional observer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ks-grok-"));
    const bin = join(dir, "fake-grok");
    await writeFile(bin, `#!/bin/sh\necho '{"type":"result","is_error":false,"session_id":"s","result":"ok"}'\n`, { mode: 0o755 });
    const lines: string[] = [];
    await createGrokRunner(dir, { bin, onLine: (l) => lines.push(l) })({ mode: "ask", prompt: "hi" }, () => {}, new AbortController().signal);
    expect(lines).toEqual(['{"type":"result","is_error":false,"session_id":"s","result":"ok"}']);
    await rm(dir, { recursive: true, force: true });
  });
});
