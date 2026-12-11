// Export a rendered note as a self-contained file: app-only links become text, images are embedded,
// and the page carries its own print-friendly styles (no scripts).

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** "Cooking/Bread Basics.md" -> "Bread Basics.<ext>", without characters file systems reject. */
export function exportFileName(path: string, ext: string): string {
  const name = path.split("/").pop()!.replace(/\.md$/i, "").replace(/[\\/:*?"<>|]/g, "-").trim() || "note";
  return `${name}.${ext}`;
}

/** Wikilinks and tags only work inside the app; keep their text. */
export function prepareForExport(html: string): string {
  return html
    .replace(/<a class="wikilink"[^>]*>([\s\S]*?)<\/a>/g, '<span class="wikilink">$1</span>')
    .replace(/<a class="tag-link"[^>]*>([\s\S]*?)<\/a>/g, '<span class="tag">$1</span>');
}

/** Replace same-site image sources with data URLs from `fetchDataUrl` (null keeps the original). */
export async function inlineImages(html: string, fetchDataUrl: (url: string) => Promise<string | null>): Promise<string> {
  const pattern = /(<img\b[^>]*?\ssrc=")([^"]+)(")/g;
  const urls = [...new Set([...html.matchAll(pattern)].map((m) => m[2]).filter((u) => !/^(https?:|data:)/i.test(u)))];
  const data = new Map<string, string>();
  for (const src of urls) {
    const url = src.replace(/&amp;/g, "&");
    const result = await fetchDataUrl(url).catch(() => null);
    if (result) data.set(src, result);
  }
  return html.replace(pattern, (whole, before: string, src: string, after: string) =>
    data.has(src) ? `${before}${data.get(src)}${after}` : whole,
  );
}

const EXPORT_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #1f1b16; font: 16px/1.65 Georgia, "Iowan Old Style", "Times New Roman", serif; }
main { max-width: 46rem; margin: 0 auto; padding: 48px 24px 64px; }
h1, h2, h3, h4 { font-family: "Helvetica Neue", Arial, sans-serif; line-height: 1.25; margin: 1.6em 0 0.5em; }
h1 { font-size: 2em; margin-top: 0; }
h2 { font-size: 1.45em; border-bottom: 1px solid #e6dfd3; padding-bottom: 0.2em; }
a { color: #b0461a; }
.wikilink { color: #b0461a; }
.tag { color: #7a6f62; font-size: 0.9em; }
code, pre { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 0.86em; }
code { background: #f4efe7; padding: 0.1em 0.35em; border-radius: 4px; }
pre { background: #f4efe7; padding: 12px 14px; border-radius: 8px; overflow-x: auto; white-space: pre-wrap; }
pre code { background: none; padding: 0; }
blockquote, .callout { margin: 1em 0; padding: 0.6em 1em; border-left: 3px solid #c2410c; background: #fbf5ee; }
.callout-title { font-weight: bold; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid #e6dfd3; padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: #f7f2ea; }
img, svg { max-width: 100%; height: auto; }
.mermaid-block { margin: 1em 0; text-align: center; }
.mermaid-src { display: none; }
hr { border: 0; border-top: 1px solid #e6dfd3; margin: 2em 0; }
@page { margin: 18mm 16mm; }
@media print {
  main { max-width: none; padding: 0; }
  pre, blockquote, .callout, table, img, svg, .mermaid-block { break-inside: avoid; }
  h1, h2, h3 { break-after: avoid; }
  a { color: inherit; }
}
`;

/** A complete HTML document for a note. Adds the title as a heading unless the note starts with one. */
export function standaloneHtml(o: { title: string; body: string }): string {
  const title = escapeHtml(o.title);
  const heading = /^\s*<h1[\s>]/i.test(o.body) ? "" : `<h1>${title}</h1>\n`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
<main>
${heading}${o.body}
</main>
</body>
</html>
`;
}
