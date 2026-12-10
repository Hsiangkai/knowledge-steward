// Provider-neutral pieces of the AI assistant: request and event types, prompts, and the runner
// signature every provider adapter (server/claude.ts, ...) implements.

export type Mode = "ask" | "create" | "expand";

export interface AssistantRequest {
  mode: Mode;
  prompt: string;
  notePath?: string;
  category?: string;
  sessionId?: string;
  /** Vault paths of files attached to this message (in attachments/). */
  attachments?: string[];
}

export type AssistantEvent =
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; detail: string }
  | { type: "done"; sessionId?: string; isError: boolean; changedFiles: string[] }
  | { type: "commit"; hash: string; message: string }
  | { type: "error"; message: string };

export const SYSTEM_PROMPT = `You are the assistant of a personal knowledge base stored as an Obsidian vault (the current working directory).
- Top-level and nested folders are categories; notes are Markdown files.
- Use Obsidian Flavored Markdown: YAML frontmatter (tags, created), [[wikilinks]] to related existing notes, callouts where helpful.
- When answering questions, search the vault first (Grep/Glob/Read) and cite notes as [[wikilinks]].
- When web tools are available, use them for URLs or topics the vault does not cover; cite web sources as Markdown links in notes you write.
- Only create or modify files when the request asks for it. Never touch the .obsidian folder.
- Keep file names human readable (Title Case, spaces allowed, .md extension).
- When a concept has structure (a flow, hierarchy, sequence, state machine, timeline or architecture), include a Mermaid diagram in a \`\`\`mermaid code block (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, mindmap, timeline). Obsidian and the web app render it. Keep diagrams small and readable, quote labels that contain special characters, and explain them in prose too.`;

function modePrompt(req: AssistantRequest): string {
  const extra = req.prompt.trim();
  switch (req.mode) {
    case "ask":
      return req.notePath ? `(Currently viewing note: ${req.notePath})\n\n${extra}` : extra;
    case "create": {
      const where = req.category ? `in the folder "${req.category}/"` : "at the vault root";
      return `Create a new, well-structured note ${where} about the following topic. Write it with the Write tool, including frontmatter (tags, created date) and [[wikilinks]] to related existing notes you find in the vault. Reply with a short summary and the note path.\n\nTopic: ${extra}`;
    }
    case "expand": {
      if (!req.notePath) throw new Error("expand requires notePath");
      const focus = extra ? `\n\nFocus: ${extra}` : "";
      return `Read the note "${req.notePath}" and expand it in place with a more detailed description: explanations, examples, and [[wikilinks]] to related notes. Preserve the existing content and frontmatter; use the Edit or Write tool on that file. Reply with a short summary of what you added.${focus}`;
    }
  }
}

export type AssistantRunner = (
  req: AssistantRequest,
  emit: (e: AssistantEvent) => void,
  signal: AbortSignal,
) => Promise<void>;

/** The prompt for a request: the mode's instructions plus a list of attached files, if any. */
export function buildPrompt(req: AssistantRequest): string {
  const base = modePrompt(req);
  if (!req.attachments?.length) return base;
  const image = req.attachments.find((p) => /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(p));
  return (
    `${base}\n\nAttached files (in the vault):\n${req.attachments.map((p) => `- ${p}`).join("\n")}\n` +
    "Read them with the Read tool (it handles PDFs and images)." +
    (image ? ` To show an image in a note, embed it as ![[${image.split("/").pop()}]].` : "")
  );
}
