import { describe, it, expect } from "vitest";
import { buildManifest, rewriteIndexHtml } from "../server/assets.ts";

describe("buildManifest", () => {
  it("starts at the base path and uses icon URLs relative to the manifest by default", () => {
    const m = buildManifest({ startUrl: "/knowledge/", iconBase: "../icons/" });
    expect(m).toMatchObject({ name: "Knowledge Steward", start_url: "/knowledge/", scope: "/knowledge/", display: "standalone" });
    expect(m.icons.map((i) => i.src)).toEqual(["../icons/icon.svg", "../icons/icon-192.png", "../icons/icon-512.png"]);
  });

  it("uses absolute URLs for a public copy", () => {
    const m = buildManifest({ startUrl: "https://example.com/kb/", iconBase: "https://cdn.example.com/kb/" });
    expect(m.start_url).toBe("https://example.com/kb/");
    expect(m.icons[0].src).toBe("https://cdn.example.com/kb/icon.svg");
  });
});

describe("rewriteIndexHtml", () => {
  const html = `<link rel="icon" href="icons/icon.svg" /><link rel="apple-touch-icon" href="icons/apple-touch-icon.png" /><link rel="manifest" href="api/manifest.webmanifest" />`;

  it("leaves the page alone without a public asset URL", () => {
    expect(rewriteIndexHtml(html, null)).toBe(html);
  });

  it("points icon and manifest links at the public asset URL", () => {
    const out = rewriteIndexHtml(html, "https://example.com/assets/");
    expect(out).toContain('href="https://example.com/assets/icon.svg"');
    expect(out).toContain('href="https://example.com/assets/apple-touch-icon.png"');
    expect(out).toContain('href="https://example.com/assets/manifest.json"');
    expect(out).not.toContain('href="icons/');
  });
});

describe("buildManifest share target", () => {
  it("registers the app as a share target for text, links and files", () => {
    const m = buildManifest({ startUrl: "/kb/", iconBase: "../icons/", shareAction: "../share" });
    expect(m.share_target).toEqual({
      action: "../share",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [{ name: "files", accept: ["image/*", "application/pdf", "text/*", ".md", ".csv", ".json"] }],
      },
    });
  });

  it("omits the share target when no action is given", () => {
    expect(buildManifest({ startUrl: "/", iconBase: "icons/" }).share_target).toBeUndefined();
  });
});
