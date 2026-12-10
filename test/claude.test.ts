import { describe, it, expect } from "vitest";
import { buildArgs, createCliRunner, StreamParser } from "../server/claude.ts";
import { buildPrompt, SYSTEM_PROMPT, type AssistantEvent } from "../server/assistant.ts";

describe("buildPrompt", () => {
  it("passes ask prompts through, mentioning the current note when given", () => {
    expect(buildPrompt({ mode: "ask", prompt: "What is linalg?" })).toBe("What is linalg?");
    const p = buildPrompt({ mode: "ask", prompt: "Summarize", notePath: "mlir/Dialects.md" });
    expect(p).toContain("mlir/Dialects.md");
    expect(p).toContain("Summarize");
  });

  it("asks to create a new note inside the chosen category", () => {
    const p = buildPrompt({ mode: "create", prompt: "Rust async runtimes", category: "rust" });
    expect(p).toContain("rust/");
    expect(p).toContain("Rust async runtimes");
  });

  it("creates at vault root when no category is given", () => {
    const p = buildPrompt({ mode: "create", prompt: "Topic" });
    expect(p).toContain("vault root");
  });

  it("asks to expand an existing note in place", () => {
    const p = buildPrompt({ mode: "expand", prompt: "focus on examples", notePath: "mlir/Dialects.md" });
    expect(p).toContain("mlir/Dialects.md");
    expect(p).toContain("focus on examples");
  });

  it("requires a note path for expand", () => {
    expect(() => buildPrompt({ mode: "expand", prompt: "" })).toThrow();
  });
});

describe("buildArgs", () => {
  it("runs headless with streaming JSON, restricted tools and no MCP", () => {
    const args = buildArgs({ prompt: "hi" });
    expect(args.slice(0, 2)).toEqual(["-p", "hi"]);
    expect(args).toContain("--verbose");
    expect(args).toContain("--include-partial-messages");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--disable-slash-commands");
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(args).not.toContain("--resume");
  });

  it("enables and pre-approves web tools by default", () => {
    const args = buildArgs({ prompt: "hi" });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob,Write,Edit,WebFetch,WebSearch");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("WebFetch,WebSearch");
  });

  it("omits web tools when web access is disabled", () => {
    const args = buildArgs({ prompt: "hi", web: false });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob,Write,Edit");
    expect(args).not.toContain("--allowedTools");
  });

  it("resumes a session and sets model when provided", () => {
    const args = buildArgs({ prompt: "more", sessionId: "abc", model: "sonnet" });
    expect(args[args.indexOf("--resume") + 1]).toBe("abc");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  });
});

describe("StreamParser", () => {
  const line = (o: unknown) => JSON.stringify(o) + "\n";

  it("emits text deltas, tool uses, changed files and final result", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    parser.push(line({ type: "system", subtype: "init", session_id: "s1" }));
    parser.push(
      line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } } }),
    );
    // split a line across chunks
    const chunk = line({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } },
    });
    parser.push(chunk.slice(0, 10));
    parser.push(chunk.slice(10));
    parser.push(
      line({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Hello" },
            { type: "tool_use", name: "Write", input: { file_path: "/vault/rust/Async.md", content: "x" } },
            { type: "tool_use", name: "Edit", input: { file_path: "/vault/mlir/Dialects.md" } },
            { type: "tool_use", name: "Read", input: { file_path: "/vault/a.md" } },
          ],
        },
      }),
    );
    parser.push(line({ type: "result", subtype: "success", session_id: "s1", is_error: false, result: "Hello" }));
    parser.end();

    expect(events).toEqual([
      { type: "session", sessionId: "s1" },
      { type: "text", text: "Hel" },
      { type: "text", text: "lo" },
      { type: "tool", name: "Write", detail: "rust/Async.md" },
      { type: "tool", name: "Edit", detail: "mlir/Dialects.md" },
      { type: "tool", name: "Read", detail: "a.md" },
      { type: "done", sessionId: "s1", isError: false, changedFiles: ["rust/Async.md", "mlir/Dialects.md"] },
    ]);
  });

  it("separates consecutive text blocks with a blank line", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    const start = line({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text", text: "" } } });
    const delta = (text: string) =>
      line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    parser.push(start + delta("First.") + start + delta("Second") + delta(" part."));
    expect(events).toEqual([
      { type: "text", text: "First." },
      { type: "text", text: "\n\nSecond" },
      { type: "text", text: " part." },
    ]);
  });

  it("surfaces the error text of a failed result before done", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    parser.push(
      line({ type: "result", subtype: "success", is_error: true, session_id: "s", result: "Invalid API key · Please run /login" }),
    );
    parser.push(
      line({ type: "result", subtype: "error_during_execution", is_error: true, session_id: "s", errors: ["boom", "bang"] }),
    );
    expect(events).toEqual([
      { type: "error", message: "Invalid API key · Please run /login" },
      { type: "done", sessionId: "s", isError: true, changedFiles: [] },
      { type: "error", message: "boom\nbang" },
      { type: "done", sessionId: "s", isError: true, changedFiles: [] },
    ]);
  });

  it("ignores malformed lines and unknown events", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    parser.push("not json\n");
    parser.push(line({ type: "rate_limit_event" }));
    parser.end();
    expect(events).toEqual([]);
  });

  it("describes WebFetch/WebSearch tool uses by url and query", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    parser.push(
      line({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "WebFetch", input: { url: "https://github.com/llvm/torch-mlir", prompt: "x" } },
            { type: "tool_use", name: "WebSearch", input: { query: "torch-mlir" } },
          ],
        },
      }),
    );
    expect(events).toEqual([
      { type: "tool", name: "WebFetch", detail: "https://github.com/llvm/torch-mlir" },
      { type: "tool", name: "WebSearch", detail: "torch-mlir" },
    ]);
  });

  it("describes Grep/Glob tool uses by pattern", () => {
    const events: AssistantEvent[] = [];
    const parser = new StreamParser((e) => events.push(e), "/vault");
    parser.push(
      line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Grep", input: { pattern: "linalg" } }] } }),
    );
    expect(events).toEqual([{ type: "tool", name: "Grep", detail: "linalg" }]);
  });
});

describe("createCliRunner", () => {
  it("passes extra environment variables to the claude process", async () => {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "ks-bin-"));
    const bin = join(dir, "fake-claude");
    await writeFile(
      bin,
      `#!/bin/sh\necho '{"type":"result","is_error":true,"session_id":"s","result":"token='"$CLAUDE_CODE_OAUTH_TOKEN"'"}'\n`,
      { mode: 0o755 },
    );
    const events: AssistantEvent[] = [];
    const runner = createCliRunner(dir, { bin, env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-test" } });
    await runner({ mode: "ask", prompt: "hi" }, (e) => events.push(e), new AbortController().signal);
    expect(events[0]).toEqual({ type: "error", message: "token=sk-test" });
    await rm(dir, { recursive: true, force: true });
  });
});

describe("SYSTEM_PROMPT", () => {
  it("asks Claude to use Mermaid diagrams for structured topics", () => {
    expect(SYSTEM_PROMPT).toMatch(/```mermaid/);
  });
});

describe("buildPrompt with attachments", () => {
  it("lists attached vault files and how to use them", () => {
    const p = buildPrompt({ mode: "ask", prompt: "Summarize this", attachments: ["attachments/paper.pdf", "attachments/leaf.png"] });
    expect(p).toContain("Summarize this");
    expect(p).toContain("- attachments/paper.pdf");
    expect(p).toContain("- attachments/leaf.png");
    expect(p).toMatch(/Read tool/);
    expect(p).toContain("![[leaf.png]]");
  });

  it("adds nothing without attachments", () => {
    expect(buildPrompt({ mode: "ask", prompt: "hi" })).toBe("hi");
  });
});
