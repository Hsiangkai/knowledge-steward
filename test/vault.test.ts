import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countWords, Vault, VaultError } from "../server/vault.ts";

let root: string;
let vault: Vault;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-vault-"));
  await mkdir(join(root, ".obsidian"));
  await writeFile(join(root, ".obsidian", "app.json"), "{}");
  await mkdir(join(root, "mlir", "passes"), { recursive: true });
  await writeFile(join(root, "mlir", "Dialects.md"), "# Dialects\nLinalg and [[Affine]].");
  await writeFile(join(root, "mlir", "passes", "Canonicalize.md"), "canonicalize pass");
  await writeFile(join(root, "Inbox.md"), "inbox");
  await writeFile(join(root, "image.png"), "binary");
  vault = new Vault(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("tree", () => {
  it("lists folders as categories and markdown notes, hiding dotfiles and non-md", async () => {
    const tree = await vault.tree();
    expect(tree).toEqual({
      name: "",
      path: "",
      type: "folder",
      children: [
        {
          name: "mlir",
          path: "mlir",
          type: "folder",
          children: [
            {
              name: "passes",
              path: "mlir/passes",
              type: "folder",
              children: [{ name: "Canonicalize", path: "mlir/passes/Canonicalize.md", type: "note" }],
            },
            { name: "Dialects", path: "mlir/Dialects.md", type: "note" },
          ],
        },
        { name: "Inbox", path: "Inbox.md", type: "note" },
      ],
    });
  });
});

describe("notes", () => {
  it("reads a note", async () => {
    expect(await vault.readNote("mlir/Dialects.md")).toBe("# Dialects\nLinalg and [[Affine]].");
  });

  it("writes a note, creating parent folders", async () => {
    await vault.writeNote("new/topic/Idea.md", "hello");
    expect(await readFile(join(root, "new/topic/Idea.md"), "utf8")).toBe("hello");
  });

  it("rejects paths escaping the vault", async () => {
    await expect(vault.readNote("../etc/passwd.md")).rejects.toThrow(VaultError);
    await expect(vault.writeNote("/tmp/x.md", "x")).rejects.toThrow(VaultError);
  });

  it("rejects non-markdown and .obsidian paths", async () => {
    await expect(vault.readNote("image.png")).rejects.toThrow(VaultError);
    await expect(vault.writeNote(".obsidian/evil.md", "x")).rejects.toThrow(VaultError);
  });

  it("throws a not-found VaultError for missing notes", async () => {
    await expect(vault.readNote("missing.md")).rejects.toMatchObject({ status: 404 });
  });

  it("resolves a wikilink target by note name anywhere in the vault", async () => {
    expect(await vault.resolveLink("Canonicalize")).toBe("mlir/passes/Canonicalize.md");
    expect(await vault.resolveLink("mlir/Dialects")).toBe("mlir/Dialects.md");
    expect(await vault.resolveLink("Nope")).toBeNull();
  });
});

describe("createNote", () => {
  it("creates a new note with parent folders", async () => {
    expect(await vault.createNote("answers/Q.md", "a")).toBe("answers/Q.md");
    expect(await readFile(join(root, "answers/Q.md"), "utf8")).toBe("a");
  });

  it("refuses to overwrite an existing note with a 409", async () => {
    await expect(vault.createNote("Inbox.md", "x")).rejects.toMatchObject({ status: 409 });
    expect(await readFile(join(root, "Inbox.md"), "utf8")).toBe("inbox");
  });

  it("rejects invalid paths", async () => {
    await expect(vault.createNote("../x.md", "x")).rejects.toThrow(VaultError);
  });
});

describe("trashNote", () => {
  it("moves a note into .trash keeping its relative path, and hides it from the tree", async () => {
    const dest = await vault.trashNote("mlir/Dialects.md");
    expect(dest).toBe(".trash/mlir/Dialects.md");
    expect(await readFile(join(root, ".trash/mlir/Dialects.md"), "utf8")).toContain("Linalg");
    await expect(vault.readNote("mlir/Dialects.md")).rejects.toMatchObject({ status: 404 });
    const tree = await vault.tree();
    expect(JSON.stringify(tree)).not.toContain("Dialects");
  });

  it("does not overwrite an earlier trashed note with the same path", async () => {
    await vault.trashNote("Inbox.md");
    await vault.writeNote("Inbox.md", "second");
    const dest = await vault.trashNote("Inbox.md");
    expect(dest).toMatch(/^\.trash\/Inbox \d+\.md$/);
    expect(await readFile(join(root, ".trash/Inbox.md"), "utf8")).toBe("inbox");
    expect(await readFile(join(root, dest), "utf8")).toBe("second");
  });

  it("returns 404 for missing notes and rejects invalid paths", async () => {
    await expect(vault.trashNote("missing.md")).rejects.toMatchObject({ status: 404 });
    await expect(vault.trashNote("../x.md")).rejects.toThrow(VaultError);
  });
});

describe("categories", () => {
  it("creates a category folder", async () => {
    await vault.createCategory("rust/async");
    const tree = await vault.tree();
    expect(tree.children!.map((c) => c.name)).toContain("rust");
  });

  it("rejects invalid category paths", async () => {
    await expect(vault.createCategory("../outside")).rejects.toThrow(VaultError);
    await expect(vault.createCategory(".obsidian/x")).rejects.toThrow(VaultError);
  });
});

describe("search", () => {
  it("matches note names and content case-insensitively with a snippet", async () => {
    const hits = await vault.search("linalg");
    expect(hits).toHaveLength(1);
    expect(hits[0].path).toBe("mlir/Dialects.md");
    expect(hits[0].snippet).toContain("Linalg");

    const byName = await vault.search("canonical");
    expect(byName.map((h) => h.path)).toEqual(["mlir/passes/Canonicalize.md"]);
  });
});

describe("links and tags", () => {
  beforeEach(async () => {
    await writeFile(
      join(root, "mlir", "Linalg.md"),
      "---\ntags: [mlir/dialects]\n---\nBuilt on [[Dialects]] and [[mlir/Dialects|the dialects note]].\nSee [[Canonicalize#Usage]] too. #compiler\n",
    );
    await writeFile(join(root, "Inbox.md"), "Read [dialects](mlir/Dialects.md) later. ![[Dialects]]\n`[[Dialects]]` in code is not a link.\n#mlir");
    await writeFile(join(root, "mlir", "Dialects.md"), "---\ntags: [mlir]\n---\n# Dialects\nSelf link [[Dialects]] is ignored. #compiler");
  });

  it("finds notes linking to a note, with the linking line as snippet", async () => {
    const links = await vault.backlinks("mlir/Dialects.md");
    expect(links.map((l) => l.path)).toEqual(["Inbox.md", "mlir/Linalg.md"]);
    expect(links[1]).toEqual({
      path: "mlir/Linalg.md",
      name: "Linalg",
      snippet: "Built on [[Dialects]] and [[mlir/Dialects|the dialects note]].",
    });
    expect((await vault.backlinks("mlir/passes/Canonicalize.md")).map((l) => l.path)).toEqual(["mlir/Linalg.md"]);
    expect(await vault.backlinks("mlir/Linalg.md")).toEqual([]);
  });

  it("counts tags across the vault", async () => {
    expect(await vault.tags()).toEqual([
      { tag: "compiler", count: 2 },
      { tag: "mlir", count: 2 },
      { tag: "mlir/dialects", count: 1 },
    ]);
  });

  it("lists notes with a tag, including nested tags", async () => {
    expect((await vault.notesWithTag("mlir")).map((n) => n.path)).toEqual(["Inbox.md", "mlir/Dialects.md", "mlir/Linalg.md"]);
    expect((await vault.notesWithTag("mlir/dialects")).map((n) => n.path)).toEqual(["mlir/Linalg.md"]);
    expect(await vault.notesWithTag("nope")).toEqual([]);
  });
});

describe("countWords", () => {
  it("counts Latin words and each CJK character", () => {
    expect(countWords("Hello, world! It's MLIR v2.")).toBe(5);
    expect(countWords("學習 MLIR 很有趣")).toBe(6);
    expect(countWords("")).toBe(0);
  });
});

describe("stats", () => {
  const day = (d: number) => new Date(2026, 11, d, 12);

  beforeEach(async () => {
    await writeFile(join(root, "mlir", "Dialects.md"), "---\ntags: [mlir]\n---\n# Dialects\nLinalg and Affine are dialects. See [[Canonicalize]].");
    await writeFile(join(root, "mlir", "passes", "Canonicalize.md"), "Folds ops. #mlir/passes");
    await writeFile(join(root, "Inbox.md"), "inbox only");
    await utimes(join(root, "mlir", "Dialects.md"), day(8), day(8));
    await utimes(join(root, "mlir", "passes", "Canonicalize.md"), day(1), day(1));
    await utimes(join(root, "Inbox.md"), day(9), day(9));
  });

  it("summarizes notes, words, categories, tags and links", async () => {
    const s = await vault.stats(day(9));
    expect(s).toMatchObject({ notes: 3, categories: 2, tags: 2, untagged: 1, links: 1 });
    expect(s.words).toBe(8 + 3 + 2);
    expect(s.byCategory).toEqual([
      { category: "mlir", notes: 2, words: 11 },
      { category: "", notes: 1, words: 2 },
    ]);
    expect(s.orphans).toEqual([{ path: "Inbox.md", name: "Inbox" }]);
    expect(s.mostLinked).toEqual([{ path: "mlir/passes/Canonicalize.md", name: "Canonicalize", count: 1 }]);
    expect(s.largest[0]).toEqual({ path: "mlir/Dialects.md", name: "Dialects", words: 8 });
    expect(s.recent.map((r) => r.path)).toEqual(["Inbox.md", "mlir/Dialects.md", "mlir/passes/Canonicalize.md"]);
  });

  it("counts notes by the week they were last edited, for the last 12 weeks", async () => {
    const { weekly } = await vault.stats(day(9));
    expect(weekly).toHaveLength(12);
    // Weeks start on Monday: Dec 7 holds the Dec 8 and Dec 9 edits, Nov 30 holds Dec 1.
    expect(weekly.at(-1)).toEqual({ week: "2026-12-07", count: 2 });
    expect(weekly.at(-2)).toEqual({ week: "2026-11-30", count: 1 });
  });
});

describe("graph", () => {
  it("returns notes as nodes and undirected, deduplicated links as edges", async () => {
    await writeFile(join(root, "mlir", "Dialects.md"), "Links to [[Canonicalize]] twice: [[Canonicalize]], and itself [[Dialects]].");
    await writeFile(join(root, "mlir", "passes", "Canonicalize.md"), "Back to [[Dialects]].");
    const g = await vault.graph();
    expect(g.nodes).toEqual([
      { id: "Inbox.md", name: "Inbox", category: "", links: 0 },
      { id: "mlir/Dialects.md", name: "Dialects", category: "mlir", links: 1 },
      { id: "mlir/passes/Canonicalize.md", name: "Canonicalize", category: "mlir", links: 1 },
    ]);
    expect(g.edges).toEqual([{ source: "mlir/Dialects.md", target: "mlir/passes/Canonicalize.md" }]);
  });
});

describe("attachments", () => {
  beforeEach(async () => {
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "diagram.png"), "PNG");
    await writeFile(join(root, "mlir", "local.jpg"), "JPG");
    await mkdir(join(root, ".obsidian", "x"), { recursive: true });
    await writeFile(join(root, ".obsidian", "x", "secret.png"), "no");
  });

  it("resolves by vault path, relative to the note, or by file name anywhere", async () => {
    expect(await vault.resolveAttachment("assets/diagram.png", "mlir/Dialects.md")).toBe("assets/diagram.png");
    expect(await vault.resolveAttachment("local.jpg", "mlir/Dialects.md")).toBe("mlir/local.jpg");
    expect(await vault.resolveAttachment("diagram.png", "Inbox.md")).toBe("assets/diagram.png");
    expect(await vault.resolveAttachment("../assets/diagram.png", "mlir/Dialects.md")).toBe("assets/diagram.png");
    expect(await vault.resolveAttachment("missing.png", "Inbox.md")).toBeNull();
  });

  it("never resolves hidden, non-image or outside paths", async () => {
    expect(await vault.resolveAttachment("secret.png", "Inbox.md")).toBeNull();
    expect(await vault.resolveAttachment(".obsidian/x/secret.png", "Inbox.md")).toBeNull();
    expect(await vault.resolveAttachment("../../etc/passwd", "Inbox.md")).toBeNull();
    expect(await vault.resolveAttachment("Inbox.md", "Inbox.md")).toBeNull();
  });
});

describe("tree: attachment folders", () => {
  it("hides folders that hold only non-note files, but keeps empty folders and folders with notes", async () => {
    await mkdir(join(root, "mlir", "attachments", "nested"), { recursive: true });
    await writeFile(join(root, "mlir", "attachments", "diagram.svg"), "<svg/>");
    await writeFile(join(root, "mlir", "attachments", "nested", "pic.png"), "PNG");
    await mkdir(join(root, "fresh-category"));
    await mkdir(join(root, "mixed"));
    await writeFile(join(root, "mixed", "a.png"), "PNG");
    await writeFile(join(root, "mixed", "Note.md"), "n");

    const tree = await vault.tree();
    const names = (n: typeof tree): string[] => (n.children ?? []).flatMap((c) => (c.type === "folder" ? [c.path, ...names(c)] : []));
    expect(names(tree)).toEqual(["fresh-category", "mixed", "mlir", "mlir/passes"]);
  });

  it("still serves images from hidden attachment folders", async () => {
    await mkdir(join(root, "mlir", "attachments"));
    await writeFile(join(root, "mlir", "attachments", "diagram.svg"), "<svg/>");
    expect(await vault.resolveAttachment("attachments/diagram.svg", "mlir/Dialects.md")).toBe("mlir/attachments/diagram.svg");
  });
});

describe("moveFolder", () => {
  beforeEach(async () => {
    await writeFile(join(root, "Inbox.md"), "See [[mlir/Dialects]], [[Dialects]] and [d](mlir/Dialects.md).\n`[[mlir/Dialects]]` stays in code.\n![[mlir/pic.png]]");
    await writeFile(join(root, "mlir", "passes", "Canonicalize.md"), "Up: [d](../Dialects.md) and [[mlir/Dialects|alias]] and [[passes/Canonicalize]].");
    await writeFile(join(root, "mlir", "pic.png"), "PNG");
  });

  it("renames a folder and rewrites path links that point into it", async () => {
    const r = await vault.moveFolder("mlir", "compiler");
    expect(r.path).toBe("compiler");
    expect(await vault.readNote("compiler/Dialects.md")).toContain("Linalg");
    const inbox = await vault.readNote("Inbox.md");
    expect(inbox).toContain("[[compiler/Dialects]]");
    expect(inbox).toContain("[[Dialects]]");
    expect(inbox).toContain("[d](compiler/Dialects.md)");
    expect(inbox).toContain("`[[mlir/Dialects]]` stays in code.");
    expect(inbox).toContain("![[compiler/pic.png]]");
    const canon = await vault.readNote("compiler/passes/Canonicalize.md");
    expect(canon).toBe("Up: [d](../Dialects.md) and [[compiler/Dialects|alias]] and [[passes/Canonicalize]].");
    expect(r.updatedNotes.sort()).toEqual(["Inbox.md", "compiler/passes/Canonicalize.md"]);
  });

  it("moves a nested folder elsewhere and fixes relative links from and to it", async () => {
    await vault.moveFolder("mlir/passes", "passes");
    expect(await vault.readNote("passes/Canonicalize.md")).toBe(
      "Up: [d](../mlir/Dialects.md) and [[mlir/Dialects|alias]] and [[passes/Canonicalize]].",
    );
  });

  it("refuses invalid moves", async () => {
    await expect(vault.moveFolder("mlir", "mlir/passes/inner")).rejects.toMatchObject({ status: 400 });
    await expect(vault.moveFolder("mlir", "mlir")).rejects.toMatchObject({ status: 400 });
    await mkdir(join(root, "taken"));
    await expect(vault.moveFolder("mlir", "taken")).rejects.toMatchObject({ status: 409 });
    await expect(vault.moveFolder("nope", "x")).rejects.toMatchObject({ status: 404 });
    await expect(vault.moveFolder("mlir", "../out")).rejects.toThrow(VaultError);
    await expect(vault.moveFolder("Inbox.md", "x")).rejects.toMatchObject({ status: 404 });
  });
});

describe("deleteFolder", () => {
  it("removes an empty folder", async () => {
    await mkdir(join(root, "empty"));
    expect(await vault.deleteFolder("empty")).toEqual({ path: "empty", notes: 0, trashedTo: null });
    expect((await vault.tree()).children!.map((c) => c.name)).not.toContain("empty");
  });

  it("moves a folder with notes to .trash, keeping earlier trashed copies", async () => {
    await vault.createCategory("old");
    await vault.writeNote("old/A.md", "a");
    expect(await vault.deleteFolder("old")).toEqual({ path: "old", notes: 1, trashedTo: ".trash/old" });
    await vault.writeNote("old/B.md", "b");
    const second = await vault.deleteFolder("old");
    expect(second.trashedTo).toMatch(/^\.trash\/old \d+$/);
    expect(await readFile(join(root, ".trash/old/A.md"), "utf8")).toBe("a");
  });

  it("404s for missing folders and rejects invalid paths", async () => {
    await expect(vault.deleteFolder("nope")).rejects.toMatchObject({ status: 404 });
    await expect(vault.deleteFolder("../x")).rejects.toThrow(VaultError);
  });
});

describe("saveAttachment", () => {
  it("saves into attachments/ with a safe, unique file name", async () => {
    expect(await vault.saveAttachment("My Photo.PNG", Buffer.from("png"))).toBe("attachments/My Photo.PNG");
    expect(await vault.saveAttachment("My Photo.PNG", Buffer.from("png2"))).toBe("attachments/My Photo-1.PNG");
    expect(await readFile(join(root, "attachments", "My Photo-1.PNG"), "utf8")).toBe("png2");
    expect(await vault.saveAttachment("../../evil/report.pdf", Buffer.from("pdf"))).toBe("attachments/report.pdf");
    expect(await vault.saveAttachment("weird:na*me?.txt", Buffer.from("t"))).toBe("attachments/weird-na-me-.txt");
  });

  it("rejects unsupported types and hidden names", async () => {
    await expect(vault.saveAttachment("run.sh", Buffer.from("x"))).rejects.toMatchObject({ status: 400 });
    await expect(vault.saveAttachment(".env", Buffer.from("x"))).rejects.toMatchObject({ status: 400 });
    await expect(vault.saveAttachment("noext", Buffer.from("x"))).rejects.toMatchObject({ status: 400 });
  });

  it("removes only files inside attachments/", async () => {
    const path = await vault.saveAttachment("a.txt", Buffer.from("a"));
    await vault.removeAttachment(path);
    await expect(vault.removeAttachment(path)).rejects.toMatchObject({ status: 404 });
    await expect(vault.removeAttachment("Inbox.md")).rejects.toMatchObject({ status: 400 });
    await expect(vault.removeAttachment("attachments/../Inbox.md")).rejects.toMatchObject({ status: 400 });
  });
});

describe("moveNote", () => {
  beforeEach(async () => {
    await writeFile(join(root, "Inbox.md"), "See [[Dialects]], [[Dialects|the dialects]], [[Dialects#Linalg]] and [d](mlir/Dialects.md).");
    await writeFile(join(root, "mlir", "Dialects.md"), "Linalg. Up: [inbox](../Inbox.md) and ![[pic.png]]");
    await writeFile(join(root, "mlir", "pic.png"), "PNG");
  });

  it("renames a note and updates links that point to it", async () => {
    const r = await vault.moveNote("mlir/Dialects.md", "mlir/MLIR Dialects.md");
    expect(r).toEqual({ path: "mlir/MLIR Dialects.md", updatedNotes: ["Inbox.md"] });
    expect(await vault.readNote("Inbox.md")).toBe(
      "See [[MLIR Dialects]], [[MLIR Dialects|the dialects]], [[MLIR Dialects#Linalg]] and [d](mlir/MLIR%20Dialects.md).",
    );
    await expect(vault.readNote("mlir/Dialects.md")).rejects.toMatchObject({ status: 404 });
  });

  it("moves a note to another folder and fixes its own relative links", async () => {
    await vault.moveNote("mlir/Dialects.md", "archive/Dialects.md");
    expect(await vault.readNote("archive/Dialects.md")).toBe("Linalg. Up: [inbox](../Inbox.md) and ![[pic.png]]");
    expect(await vault.readNote("Inbox.md")).toContain("[d](archive/Dialects.md)");
    expect(await vault.readNote("Inbox.md")).toContain("See [[Dialects]]");
  });

  it("refuses conflicts, missing notes and invalid paths", async () => {
    await expect(vault.moveNote("mlir/Dialects.md", "Inbox.md")).rejects.toMatchObject({ status: 409 });
    await expect(vault.moveNote("nope.md", "x.md")).rejects.toMatchObject({ status: 404 });
    await expect(vault.moveNote("mlir/Dialects.md", "../x.md")).rejects.toMatchObject({ status: 400 });
    await expect(vault.moveNote("mlir/Dialects.md", "mlir/Dialects.md")).rejects.toMatchObject({ status: 400 });
  });
});
