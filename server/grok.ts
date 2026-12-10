import { spawn } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import { buildPrompt, SYSTEM_PROMPT, type AssistantEvent, type AssistantRunner } from "./assistant.ts";
import { buildCardsPrompt, parseCardsResult, type CardGenerator } from "./cardgen.ts";

// Grok imports Claude Code, Codex and Cursor configuration (skills, global instructions, MCP servers,
// hooks, agents, sessions) by default; these switch all of it off so runs see only the vault.
const VENDORS = ["CLAUDE", "CODEX", "CURSOR"];
const KINDS = ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS", "SESSIONS"];

export function grokEnv(): Record<string, string> {
  return Object.fromEntries(VENDORS.flatMap((v) => KINDS.map((k) => [`GROK_${v}_${k}_ENABLED`, "0"])));
}

/**
 * Headless Grok run confined to the vault: the `strict` sandbox (enforced by the OS) limits reads to
 * the working folder plus system files and writes to the working folder and temp folders, so edits
 * can be auto-approved. File tools only; no memory, subagents or (unless allowed) web.
 */
export function buildGrokArgs(o: { prompt: string; web?: boolean; model?: string; sessionId?: string }): string[] {
  const args = [
    "-p",
    o.prompt,
    "--output-format",
    "stream-json",
    "--sandbox",
    "strict",
    "--always-approve",
    "--tools",
    "Read,Grep,Glob,Write,Edit",
    "--no-memory",
    "--no-subagents",
    "--rules",
    SYSTEM_PROMPT,
  ];
  if (!o.web) args.push("--disable-web-search");
  if (o.model) args.push("-m", o.model);
  if (o.sessionId) args.push("--resume", o.sessionId);
  return args;
}

const TOOL_NAMES: Record<string, string> = {
  glob: "Glob",
  grep: "Grep",
  search: "Grep",
  read_file: "Read",
  read: "Read",
  write: "Write",
  search_replace: "Edit",
  edit: "Edit",
  web_search: "WebSearch",
  web_fetch: "WebFetch",
};
const WRITE_TOOLS = new Set(["Write", "Edit"]);

/** A Grok tool call as { name, args, result }, from either of its two shapes. */
function readToolCall(call: any): { name: string; args: any; result: any } {
  if (call?.function) {
    let args: any = {};
    try {
      args = JSON.parse(call.function.arguments ?? "{}");
    } catch {
      // keep empty
    }
    return { name: TOOL_NAMES[call.function.name] ?? call.function.name, args, result: call.function.result };
  }
  const key = Object.keys(call ?? {}).find((k) => k.endsWith("ToolCall")) ?? "";
  const base = key.replace(/ToolCall$/, "");
  return { name: TOOL_NAMES[base] ?? base.charAt(0).toUpperCase() + base.slice(1), args: call?.[key]?.args ?? {}, result: call?.[key]?.result };
}

/** Parses Grok's stream-json (NDJSON) output into AssistantEvents. */
export class GrokStreamParser {
  private buf = "";
  private changed: string[] = [];
  done = false;

  constructor(private emit: (e: AssistantEvent) => void, private vaultRoot: string) {}

  push(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (line) this.handle(line);
    }
  }

  end(): void {
    if (this.buf.trim()) this.handle(this.buf.trim());
    this.buf = "";
  }

  private rel(p: string): string {
    return isAbsolute(p) ? relative(this.vaultRoot, p) : p;
  }

  private handle(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "system" && msg.subtype === "init" && msg.session_id) {
      this.emit({ type: "session", sessionId: msg.session_id });
    } else if (msg.type === "assistant") {
      for (const block of msg.message?.content ?? []) {
        if (block.type === "text" && block.text) this.emit({ type: "text", text: block.text });
      }
    } else if (msg.type === "tool_call") {
      const { name, args, result } = readToolCall(msg.tool_call);
      const target = args.file_path ?? args.path;
      if (msg.subtype === "started") {
        const detail = target ? this.rel(target) : String(args.target_directory ?? args.pattern ?? args.query ?? args.url ?? "");
        this.emit({ type: "tool", name, detail });
      } else if (msg.subtype === "completed" && WRITE_TOOLS.has(name) && target && result && !result.error) {
        const path = this.rel(target);
        if (!this.changed.includes(path)) this.changed.push(path);
      }
    } else if (msg.type === "result") {
      this.done = true;
      if (msg.is_error) this.emit({ type: "error", message: String(msg.result || msg.subtype || "Grok run failed") });
      this.emit({ type: "done", sessionId: msg.session_id, isError: Boolean(msg.is_error), changedFiles: this.changed });
    }
  }
}

function spawnGrok(bin: string, args: string[], cwd: string, env?: Record<string, string>) {
  return spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, ...grokEnv() } });
}

export function createGrokRunner(
  vaultRoot: string,
  opts: {
    bin?: string;
    model?: string;
    web?: boolean;
    env?: Record<string, string>;
    /** Sees every raw stream-json line (diagnostics, e.g. scripts/check-grok.ts). */
    onLine?: (line: string) => void;
  } = {},
): AssistantRunner {
  return (req, emit, signal) =>
    new Promise((resolve) => {
      const args = buildGrokArgs({ prompt: buildPrompt(req), web: opts.web, model: opts.model, sessionId: req.sessionId });
      const child = spawnGrok(opts.bin ?? "grok", args, vaultRoot, opts.env);
      const parser = new GrokStreamParser(emit, vaultRoot);
      let stderr = "";
      let partial = "";
      const onAbort = () => child.kill("SIGTERM");
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8").on("data", (c: string) => {
        if (opts.onLine) {
          const lines = (partial + c).split("\n");
          partial = lines.pop()!;
          lines.filter((l) => l.trim()).forEach(opts.onLine);
        }
        parser.push(c);
      });
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.on("error", (err) => emit({ type: "error", message: `Failed to start grok: ${err.message}` }));
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (opts.onLine && partial.trim()) opts.onLine(partial);
        parser.end();
        if (!parser.done && !signal.aborted) emit({ type: "error", message: stderr.trim() || `grok exited with code ${code}` });
        resolve();
      });
    });
}

/** Flashcards via Grok: no tools, the note inline, JSON requested in the prompt (no schema support). */
export function createGrokCardGenerator(
  vaultRoot: string,
  opts: { bin?: string; model?: string; env?: Record<string, string> } = {},
): CardGenerator {
  return (req, signal) =>
    new Promise((resolve, reject) => {
      const prompt = `${buildCardsPrompt(req)}\n\nReply with only JSON of the form {"cards":[{"front":"...","back":"..."}]} and nothing else.`;
      const args = ["-p", prompt, "--output-format", "json", "--sandbox", "strict", "--tools", "", "--no-memory", "--no-subagents", "--disable-web-search"];
      if (opts.model) args.push("-m", opts.model);
      const child = spawnGrok(opts.bin ?? "grok", args, vaultRoot, opts.env);
      let stdout = "";
      let stderr = "";
      const onAbort = () => child.kill("SIGTERM");
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout += c));
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.on("error", (err) => reject(new Error(`Failed to start grok: ${err.message}`)));
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) return reject(new Error("Card generation cancelled"));
        try {
          resolve(parseCardsResult(stdout));
        } catch (e) {
          reject(stdout.trim() ? e : new Error(stderr.trim() || `grok exited with code ${code}`));
        }
      });
    });
}
