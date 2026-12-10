import { spawn } from "node:child_process";
import { relative } from "node:path";
import { buildPrompt, SYSTEM_PROMPT, type AssistantEvent, type AssistantRunner } from "./assistant.ts";

const FILE_TOOLS = ["Read", "Grep", "Glob", "Write", "Edit"];
const WEB_TOOLS = ["WebFetch", "WebSearch"];

export function buildArgs(opts: { prompt: string; sessionId?: string; model?: string; web?: boolean }): string[] {
  const web = opts.web ?? true;
  const args = [
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--tools",
    [...FILE_TOOLS, ...(web ? WEB_TOOLS : [])].join(","),
    "--permission-mode",
    "acceptEdits",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--append-system-prompt",
    SYSTEM_PROMPT,
  ];
  // Headless runs cannot answer permission prompts, so web tools must be pre-approved.
  if (web) args.push("--allowedTools", WEB_TOOLS.join(","));
  if (opts.sessionId) args.push("--resume", opts.sessionId);
  if (opts.model) args.push("--model", opts.model);
  return args;
}

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);

/** Incrementally parses claude's stream-json (NDJSON) output into AssistantEvents. */
export class StreamParser {
  private buf = "";
  private changed: string[] = [];
  private sawText = false;
  private newTextBlock = false;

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
    return p.startsWith("/") ? relative(this.vaultRoot, p) : p;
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
    } else if (msg.type === "stream_event") {
      const ev = msg.event;
      if (ev?.type === "content_block_start" && ev.content_block?.type === "text") {
        this.newTextBlock = true;
      } else if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
        // Separate text blocks (e.g. before and after a tool call) so they don't run together.
        const sep = this.newTextBlock && this.sawText ? "\n\n" : "";
        this.newTextBlock = false;
        this.sawText = true;
        this.emit({ type: "text", text: sep + ev.delta.text });
      }
    } else if (msg.type === "assistant") {
      for (const block of msg.message?.content ?? []) {
        if (block.type !== "tool_use") continue;
        const input = block.input ?? {};
        const detail = input.file_path
          ? this.rel(input.file_path)
          : String(input.url ?? input.query ?? input.pattern ?? input.path ?? "");
        if (WRITE_TOOLS.has(block.name) && input.file_path && !this.changed.includes(detail)) {
          this.changed.push(detail);
        }
        this.emit({ type: "tool", name: block.name, detail });
      }
    } else if (msg.type === "result") {
      if (msg.is_error) {
        const detail = msg.result || (Array.isArray(msg.errors) ? msg.errors.join("\n") : "") || msg.subtype;
        this.emit({ type: "error", message: String(detail || "Claude run failed") });
      }
      this.emit({
        type: "done",
        sessionId: msg.session_id,
        isError: Boolean(msg.is_error),
        changedFiles: this.changed,
      });
    }
  }
}

/** Runs the real `claude` CLI with the vault as working directory. */
export function createCliRunner(
  vaultRoot: string,
  opts: { bin?: string; model?: string; web?: boolean; env?: Record<string, string> } = {},
): AssistantRunner {
  return (req, emit, signal) =>
    new Promise((resolve) => {
      const args = buildArgs({ prompt: buildPrompt(req), sessionId: req.sessionId, model: opts.model, web: opts.web });
      const child = spawn(opts.bin ?? "claude", args, {
        cwd: vaultRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...opts.env },
      });
      let stderr = "";
      let sawDone = false;
      const parser = new StreamParser((e) => {
        if (e.type === "done") sawDone = true;
        emit(e);
      }, vaultRoot);
      const onAbort = () => child.kill("SIGTERM");
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8").on("data", (c: string) => parser.push(c));
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.on("error", (err) => {
        emit({ type: "error", message: `Failed to start claude: ${err.message}` });
      });
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        parser.end();
        if (!sawDone && !signal.aborted) {
          emit({ type: "error", message: stderr.trim() || `claude exited with code ${code}` });
        }
        resolve();
      });
    });
}
