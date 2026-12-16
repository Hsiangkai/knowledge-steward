import type { TreeNode } from "./api.ts";

export function folderStats(node: TreeNode): { notes: number; folders: number } {
  let notes = 0;
  let folders = 0;
  for (const c of node.children ?? []) {
    if (c.type === "note") notes++;
    else {
      const s = folderStats(c);
      folders += 1 + s.folders;
      notes += s.notes;
    }
  }
  return { notes, folders };
}

export function findFolder(root: TreeNode, path: string): TreeNode | null {
  if (!path) return root;
  for (const c of root.children ?? []) {
    if (c.type !== "folder") continue;
    if (c.path === path) return c;
    if (path.startsWith(c.path + "/")) return findFolder(c, path);
  }
  return null;
}

export const noteTitle = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

export function breadcrumbs(notePath: string): { name: string; path: string }[] {
  const parts = notePath.split("/").slice(0, -1);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
}

const TITLE_MAX = 60;

/** Derive a file-name-safe note title from a question. */
export function suggestTitle(question: string): string {
  const firstSentence = question.trim().split(/(?<=[.?!])\s+|\n/)[0];
  let t = firstSentence
    .replace(/[\/\\:*?"<>|#^[\]\s]+/g, " ")
    .trim()
    .replace(/\.+$/, "");
  if (t.length > TITLE_MAX) {
    t = t.slice(0, TITLE_MAX + 1);
    t = t.slice(0, t.lastIndexOf(" ") > 0 ? t.lastIndexOf(" ") : TITLE_MAX).trim();
  }
  return t || "Claude answer";
}

/** Markdown for a note saved from a Claude answer: frontmatter, the question as a callout, then the answer. */
export function composeAnswerNote(o: { question: string; answer: string; category: string; date: string }): string {
  const folderTag = o.category ? o.category.split("/").pop()!.replace(/\s+/g, "-") : "";
  const tags = [folderTag, "claude-answer"].filter(Boolean).join(", ");
  const quoted = o.question
    .trim()
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");
  return (
    `---\ntags: [${tags}]\ncreated: ${o.date}\nsource: claude\n---\n\n` +
    `> [!question]\n${quoted}\n\n` +
    `${o.answer.trim()}\n`
  );
}

export function folderPaths(root: TreeNode): string[] {
  const out: string[] = [];
  const walk = (n: TreeNode) => {
    for (const c of n.children ?? []) {
      if (c.type !== "folder") continue;
      out.push(c.path);
      walk(c);
    }
  };
  walk(root);
  return out;
}

type AnswerPart = { kind: "text"; text: string } | { kind: "tool"; name: string; detail: string };

/** The answer proper: text after Claude's last tool call (earlier text is narration), else all text. */
export function finalAnswer(parts: AnswerPart[]): string {
  const join = (ps: AnswerPart[]) =>
    ps
      .flatMap((p) => (p.kind === "text" && p.text.trim() ? [p.text.trim()] : []))
      .join("\n\n");
  const lastTool = parts.map((p) => p.kind).lastIndexOf("tool");
  return join(parts.slice(lastTool + 1)) || join(parts);
}

/** Example prompts for the assistant, built from the vault's largest categories (none are hard-coded). */
export function promptSuggestions(tree: TreeNode | null): { ask: string[]; create: string[]; expand: string[] } {
  const top = (tree?.children ?? [])
    .filter((c) => c.type === "folder")
    .map((c) => ({ name: c.name, notes: folderStats(c).notes }))
    .filter((c) => c.notes > 0)
    .sort((a, b) => b.notes - a.notes || a.name.localeCompare(b.name))
    .map((c) => c.name);
  const [first, second] = top;
  return {
    ask: [
      first ? `What have I written about ${first}?` : "What have I written about recently?",
      first && second ? `How are my ${first} and ${second} notes connected?` : "Which of my notes are most connected?",
      "What should I review or expand next?",
    ],
    create: [
      first ? `A note that ties together my ${first} notes` : "A one-page introduction to a topic I'm learning",
      "Summarize a web page I paste here into a note",
    ],
    expand: ["Add worked examples", "Add a section on common pitfalls", "Link it to related notes"],
  };
}

/** The vault path for a note given a category ("" for the root) and a name, with or without .md. */
export function movedNotePath(location: string, name: string): string {
  const file = name.trim().replace(/\.md$/i, "") + ".md";
  return location ? `${location}/${file}` : file;
}

/** The Expand prompt that works an answer from the chat into the note it was about. */
export function addAnswerPrompt(o: { question: string; answer: string }): string {
  return [
    "Work this question and its answer into the note, where it fits: extend a matching section or add a new one.",
    "Keep the note's structure and voice, rewrite the answer as note content (not as a chat reply), and skip anything the note already covers.",
    "",
    `Question: ${o.question.trim()}`,
    "",
    `Answer:\n${o.answer.trim()}`,
  ].join("\n");
}
