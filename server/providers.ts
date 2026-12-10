import { spawn } from "node:child_process";
import type { AssistantRunner } from "./assistant.ts";
import type { CardGenerator } from "./cardgen.ts";
import { createCardGenerator } from "./cardgen.ts";
import { createCliRunner } from "./claude.ts";
import { createGrokCardGenerator, createGrokRunner } from "./grok.ts";

export interface AiModel {
  /** Passed to the CLI's model option; "" uses the CLI's default. */
  id: string;
  label: string;
}

/**
 * An AI assistant CLI the app can use. Adding a CLI means writing one of these: a streaming chat
 * runner confined to the vault, a structured-output flashcard generator, and an availability check.
 */
export interface AiProvider {
  id: string;
  name: string;
  models: AiModel[];
  /** Whether the CLI is installed and runnable on this machine. */
  available(): Promise<boolean>;
  runner(model?: string): AssistantRunner;
  cardGenerator(model?: string): CardGenerator;
}

/** Whether `bin --version` runs successfully (cached for a minute). */
function cliCheck(bin: string): () => Promise<boolean> {
  let cached: { at: number; ok: boolean } | null = null;
  return () => {
    if (cached && Date.now() - cached.at < 60_000) return Promise.resolve(cached.ok);
    return new Promise((resolve) => {
      const child = spawn(bin, ["--version"], { stdio: "ignore" });
      const done = (ok: boolean) => {
        cached = { at: Date.now(), ok };
        resolve(ok);
      };
      child.on("error", () => done(false));
      child.on("close", (code) => done(code === 0));
    });
  };
}

export function claudeProvider(
  vaultRoot: string,
  opts: { bin?: string; defaultModel?: string; env?: Record<string, string>; web?: boolean } = {},
): AiProvider {
  const bin = opts.bin ?? "claude";
  const model = (m?: string) => m || opts.defaultModel;
  return {
    id: "claude",
    name: "Claude",
    models: [
      { id: "", label: opts.defaultModel ? `Default (${opts.defaultModel})` : "Default" },
      { id: "opus", label: "Opus" },
      { id: "sonnet", label: "Sonnet" },
      { id: "haiku", label: "Haiku" },
    ],
    available: cliCheck(bin),
    runner: (m) => createCliRunner(vaultRoot, { bin, model: model(m), env: opts.env, web: opts.web }),
    cardGenerator: (m) => createCardGenerator(vaultRoot, { bin, model: model(m), env: opts.env }),
  };
}

/**
 * Grok (experimental): runs in Grok's `strict` OS sandbox with its Claude/Codex/Cursor compatibility
 * imports off, so it can read and write only the vault (see server/grok.ts).
 */
export function grokProvider(
  vaultRoot: string,
  opts: { bin?: string; defaultModel?: string; env?: Record<string, string>; web?: boolean } = {},
): AiProvider {
  const bin = opts.bin ?? "grok";
  const model = (m?: string) => m || opts.defaultModel;
  return {
    id: "grok",
    name: "Grok",
    models: [
      { id: "", label: opts.defaultModel ? `Default (${opts.defaultModel})` : "Default" },
      { id: "grok-4.7", label: "4.7" },
      { id: "grok-4.6", label: "4.6" },
    ],
    available: cliCheck(bin),
    runner: (m) => createGrokRunner(vaultRoot, { bin, model: model(m), env: opts.env, web: opts.web }),
    cardGenerator: (m) => createGrokCardGenerator(vaultRoot, { bin, model: model(m), env: opts.env }),
  };
}
