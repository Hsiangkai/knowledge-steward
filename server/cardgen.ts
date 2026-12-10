import { spawn } from "node:child_process";

export interface CardDraft {
  front: string;
  back: string;
}

export interface CardRequest {
  notePath: string;
  content: string;
  /** Fronts of cards the note already has, so Claude avoids duplicates. */
  existing: string[];
}

export type CardGenerator = (req: CardRequest, signal: AbortSignal) => Promise<CardDraft[]>;

const CARDS_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: { front: { type: "string" }, back: { type: "string" } },
        required: ["front", "back"],
      },
    },
  },
  required: ["cards"],
};

export function buildCardsPrompt(req: CardRequest): string {
  const existing = req.existing.length
    ? `\nThe note already has these cards; do not repeat or rephrase them:\n${req.existing.map((f) => `- ${f}`).join("\n")}\n`
    : "";
  return `Create spaced-repetition flashcards that help me remember the knowledge in the note "${req.notePath}".

Guidelines:
- One idea per card (atomic). Prefer "why", "how" and "what is the difference" questions over trivia.
- The front is a specific question that makes sense without seeing the note; include needed context.
- The back is a concise, correct answer (1-3 sentences, or a short list). Markdown and inline code are fine.
- Skip trivial, ambiguous or yes/no cards. Make about 3-15 cards depending on how much substance the note has.
- Use only facts stated in or directly implied by the note.
${existing}
Note content:
<note>
${req.content}
</note>`;
}

export function buildCardsArgs(prompt: string, model?: string): string[] {
  const args = [
    "-p",
    prompt,
    "--output-format",
    "json",
    "--tools",
    "",
    "--json-schema",
    JSON.stringify(CARDS_SCHEMA),
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
  ];
  if (model) args.push("--model", model);
  return args;
}

const clean = (cards: unknown): CardDraft[] =>
  (Array.isArray(cards) ? cards : [])
    .map((c: any) => ({ front: String(c?.front ?? "").trim(), back: String(c?.back ?? "").trim() }))
    .filter((c) => c.front && c.back);

/** Extract cards from `claude -p --output-format json` stdout. */
export function parseCardsResult(stdout: string): CardDraft[] {
  const out = JSON.parse(stdout);
  if (out.is_error) throw new Error(String(out.result || out.subtype || "Card generation failed"));
  let cards = clean(out.structured_output?.cards);
  if (!cards.length && typeof out.result === "string") {
    const text = out.result.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "");
    try {
      cards = clean(JSON.parse(text).cards);
    } catch {
      // not JSON; handled below
    }
  }
  if (!cards.length) throw new Error("Claude returned no cards for this note.");
  return cards;
}

/** Generates cards with the `claude` CLI: no tools, note content inline, schema-validated JSON out. */
export function createCardGenerator(
  vaultRoot: string,
  opts: { bin?: string; model?: string; env?: Record<string, string> } = {},
): CardGenerator {
  return (req, signal) =>
    new Promise((resolve, reject) => {
      const child = spawn(opts.bin ?? "claude", buildCardsArgs(buildCardsPrompt(req), opts.model), {
        cwd: vaultRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...opts.env },
      });
      let stdout = "";
      let stderr = "";
      const onAbort = () => child.kill("SIGTERM");
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout += c));
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.on("error", (err) => reject(new Error(`Failed to start claude: ${err.message}`)));
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) return reject(new Error("Card generation cancelled"));
        try {
          resolve(parseCardsResult(stdout));
        } catch (e) {
          reject(stdout.trim() ? e : new Error(stderr.trim() || `claude exited with code ${code}`));
        }
      });
    });
}
