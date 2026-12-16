import { describe, it, expect } from "vitest";
import { folderStats, findFolder, noteTitle, breadcrumbs, suggestTitle, composeAnswerNote, folderPaths, finalAnswer, promptSuggestions, addAnswerPrompt } from "../web/src/notes.ts";
import type { TreeNode } from "../web/src/api.ts";

const tree: TreeNode = {
  name: "",
  path: "",
  type: "folder",
  children: [
    {
      name: "mlir",
      path: "mlir",
      type: "folder",
      children: [
        { name: "passes", path: "mlir/passes", type: "folder", children: [{ name: "C", path: "mlir/passes/C.md", type: "note" }] },
        { name: "D", path: "mlir/D.md", type: "note" },
      ],
    },
    { name: "Inbox", path: "Inbox.md", type: "note" },
  ],
};

describe("folderStats", () => {
  it("counts notes recursively and subfolders", () => {
    expect(folderStats(tree)).toEqual({ notes: 3, folders: 2 });
    expect(folderStats(tree.children![0])).toEqual({ notes: 2, folders: 1 });
  });
});

describe("findFolder", () => {
  it("finds folders by path, root for empty path", () => {
    expect(findFolder(tree, "mlir/passes")?.name).toBe("passes");
    expect(findFolder(tree, "")).toBe(tree);
    expect(findFolder(tree, "nope")).toBeNull();
  });
});

describe("noteTitle / breadcrumbs", () => {
  it("derives title and folder crumbs from a note path", () => {
    expect(noteTitle("mlir/passes/Canonicalize.md")).toBe("Canonicalize");
    expect(breadcrumbs("mlir/passes/Canonicalize.md")).toEqual([
      { name: "mlir", path: "mlir" },
      { name: "passes", path: "mlir/passes" },
    ]);
    expect(breadcrumbs("Inbox.md")).toEqual([]);
  });
});

describe("suggestTitle", () => {
  it("turns a question into a file-safe title", () => {
    expect(suggestTitle("What is MLIR's linalg dialect?")).toBe("What is MLIR's linalg dialect");
    expect(suggestTitle("  a/b: c*d \"e\" <f>|g#h^[i] more")).toBe("a b c d e f g h i more");
  });

  it("uses only the first sentence or line", () => {
    expect(suggestTitle("In two sentences: what do the mlir notes cover? Cite notes. Do not write files.")).toBe(
      "In two sentences what do the mlir notes cover",
    );
    expect(suggestTitle("Explain tiling\nwith examples")).toBe("Explain tiling");
    expect(suggestTitle("What is v1.2 of LLVM?")).toBe("What is v1.2 of LLVM");
  });

  it("truncates long questions at a word boundary", () => {
    const t = suggestTitle("word ".repeat(30));
    expect(t.length).toBeLessThanOrEqual(60);
    expect(t.endsWith("word")).toBe(true);
  });

  it("falls back when nothing usable is left", () => {
    expect(suggestTitle("???")).toBe("Claude answer");
  });
});

describe("composeAnswerNote", () => {
  it("builds frontmatter, the question as a callout, and the answer", () => {
    const note = composeAnswerNote({
      question: "What is linalg?\nAnd why?",
      answer: "Linalg is a dialect. See [[Dialects]].",
      category: "mlir/passes",
      date: "2026-12-09",
    });
    expect(note).toBe(
      "---\ntags: [passes, claude-answer]\ncreated: 2026-12-09\nsource: claude\n---\n\n" +
        "> [!question]\n> What is linalg?\n> And why?\n\n" +
        "Linalg is a dialect. See [[Dialects]].\n",
    );
  });

  it("uses only the claude-answer tag at the library root", () => {
    expect(composeAnswerNote({ question: "q", answer: "a", category: "", date: "d" })).toContain("tags: [claude-answer]");
  });
});

describe("folderPaths", () => {
  it("lists every folder path depth-first", () => {
    expect(folderPaths(tree)).toEqual(["mlir", "mlir/passes"]);
  });
});

describe("finalAnswer", () => {
  it("keeps only the text after the last tool call", () => {
    expect(
      finalAnswer([
        { kind: "text", text: "Let me skim the notes." },
        { kind: "tool", name: "Read", detail: "a.md" },
        { kind: "text", text: "The answer.\n" },
        { kind: "text", text: "More." },
      ]),
    ).toBe("The answer.\n\nMore.");
  });

  it("uses all text when there were no tool calls, and falls back if the tail is empty", () => {
    expect(finalAnswer([{ kind: "text", text: "Just text." }])).toBe("Just text.");
    expect(
      finalAnswer([
        { kind: "text", text: "Before." },
        { kind: "tool", name: "Read", detail: "a.md" },
      ]),
    ).toBe("Before.");
  });
});

describe("promptSuggestions", () => {
  const vault: TreeNode = {
    name: "",
    path: "",
    type: "folder",
    children: [
      { name: "small", path: "small", type: "folder", children: [{ name: "a", path: "small/a.md", type: "note" }] },
      {
        name: "big",
        path: "big",
        type: "folder",
        children: ["x", "y", "z"].map((n) => ({ name: n, path: `big/${n}.md`, type: "note" as const })),
      },
      { name: "empty", path: "empty", type: "folder", children: [] },
    ],
  };

  it("names the vault's largest categories", () => {
    const s = promptSuggestions(vault);
    expect(s.ask[0]).toBe("What have I written about big?");
    expect(s.ask[1]).toBe("How are my big and small notes connected?");
    expect(s.create[0]).toBe("A note that ties together my big notes");
    expect(s.expand).toHaveLength(3);
  });

  it("falls back to generic prompts for an empty vault", () => {
    const s = promptSuggestions({ name: "", path: "", type: "folder", children: [] });
    expect(s.ask).toEqual(["What have I written about recently?", "Which of my notes are most connected?", "What should I review or expand next?"]);
    expect(s.create[0]).toBe("A one-page introduction to a topic I'm learning");
  });
});

describe("addAnswerPrompt", () => {
  it("asks to work a Q&A into the note without duplicating it", () => {
    const p = addAnswerPrompt({ question: "Why rest dough?", answer: "Gluten relaxes.\n\nIt shapes better." });
    expect(p).toContain("Question: Why rest dough?");
    expect(p).toContain("Answer:\nGluten relaxes.\n\nIt shapes better.");
    expect(p).toMatch(/where it fits/);
    expect(p).toMatch(/already/);
  });
});
