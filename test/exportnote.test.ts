import { describe, it, expect } from "vitest";
import { exportFileName, inlineImages, prepareForExport, standaloneHtml } from "../web/src/exportNote.ts";

describe("exportFileName", () => {
  it("uses the note's name with the new extension", () => {
    expect(exportFileName("Cooking/Bread Basics.md", "html")).toBe("Bread Basics.html");
    expect(exportFileName("a/What: is it?.md", "pdf")).toBe("What- is it-.pdf");
  });
});

describe("prepareForExport", () => {
  it("turns app-only links into plain text and keeps real links", () => {
    const html =
      '<p>See <a class="wikilink" data-target="Bread" href="#">Bread</a> and ' +
      '<a class="tag-link" data-tag="baking" href="#">#baking</a> or <a href="https://example.com">site</a>.</p>';
    expect(prepareForExport(html)).toBe(
      '<p>See <span class="wikilink">Bread</span> and <span class="tag">#baking</span> or <a href="https://example.com">site</a>.</p>',
    );
  });
});

describe("inlineImages", () => {
  it("embeds same-site images as data URLs and leaves others alone", async () => {
    const html = '<img class="embed" src="/kb/api/attachment?target=a.png&amp;from=x" alt="a"><img src="https://example.com/b.png">';
    const seen: string[] = [];
    const out = await inlineImages(html, async (url) => {
      seen.push(url);
      return "data:image/png;base64,AAAA";
    });
    expect(seen).toEqual(["/kb/api/attachment?target=a.png&from=x"]);
    expect(out).toBe('<img class="embed" src="data:image/png;base64,AAAA" alt="a"><img src="https://example.com/b.png">');
  });

  it("keeps the original src when an image can't be fetched", async () => {
    const html = '<img src="/api/attachment?target=x.png">';
    expect(await inlineImages(html, async () => null)).toBe(html);
  });
});

describe("standaloneHtml", () => {
  it("builds a complete, self-contained document", () => {
    const doc = standaloneHtml({ title: "Bread <Basics>", body: "<p>Hi</p>" });
    expect(doc).toMatch(/^<!doctype html>/);
    expect(doc).toContain('<meta charset="utf-8">');
    expect(doc).toContain("<title>Bread &lt;Basics&gt;</title>");
    expect(doc).toContain("<h1>Bread &lt;Basics&gt;</h1>");
    expect(doc).toContain("<p>Hi</p>");
    expect(doc).toContain("<style>");
    expect(doc).not.toMatch(/<script/);
  });
});
