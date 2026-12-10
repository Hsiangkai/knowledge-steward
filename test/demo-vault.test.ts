import { describe, it, expect } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Vault } from "../server/vault.ts";
import { renderMarkdown } from "../web/src/markdown.ts";
import { splitFrontmatter } from "../shared/frontmatter.ts";

// The bundled demo vault is used for first runs and screenshots; keep it working and generic.
const root = fileURLToPath(new URL("../examples/vault", import.meta.url));
const vault = new Vault(root);

describe("demo vault", () => {
  it("has categories (attachment folders hidden) and notes", async () => {
    const tree = await vault.tree();
    expect(tree.children!.map((c) => c.name)).toEqual(["Cooking", "Programming", "Science", "Inbox", "Welcome"]);
    const science = tree.children!.find((c) => c.name === "Science")!;
    expect(science.children!.map((c) => c.name)).toEqual(["Photosynthesis"]);
  });

  it("has working links, tags and an image", async () => {
    expect((await vault.backlinks("Programming/Git Basics.md")).map((b) => b.path)).toEqual([
      "Programming/Branching Strategies.md",
      "Welcome.md",
    ]);
    expect((await vault.tags()).map((t) => t.tag)).toContain("version-control");
    expect(await vault.resolveAttachment("leaf.svg", "Science/Photosynthesis.md")).toBe("Science/attachments/leaf.svg");
    expect((await vault.stats()).orphans.map((o) => o.name)).toEqual(["Inbox"]);
  });

  it("shows the Mermaid diagram instead of its text fallback", async () => {
    const { body } = splitFrontmatter(await vault.readNote("Science/Photosynthesis.md"));
    const html = renderMarkdown(body, { notePath: "Science/Photosynthesis.md" });
    expect(html).toContain("mermaid-block");
    expect(html).not.toContain("light reactions --&gt;");
  });

  it("contains no personal data", async () => {
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(join(dir, e.name));
        else files.push(join(dir, e.name));
      }
    };
    await walk(root);
    for (const f of files) expect(await readFile(f, "utf8")).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|\/Users\/|\/home\//i);
  });
});
