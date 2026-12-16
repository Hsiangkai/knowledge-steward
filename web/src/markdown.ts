import { noteHref } from "./links.ts";
import { Marked, type TokenizerExtension, type RendererExtension } from "marked";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Note being rendered, so relative image paths resolve against its folder. */
let currentNote = "";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

const attachmentUrl = (target: string) =>
  `${import.meta.env.BASE_URL}api/attachment?target=${encodeURIComponent(target)}&from=${encodeURIComponent(currentNote)}`;

const img = (src: string, alt: string, width?: string) =>
  `<img class="embed" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${width ? ` width="${width}"` : ""}>`;

const wikilink: TokenizerExtension & RendererExtension = {
  name: "wikilink",
  level: "inline",
  start: (src: string) => src.indexOf("[["),
  tokenizer(src: string) {
    const m = /^(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src);
    if (!m) return undefined;
    const raw = m[2].trim();
    return { type: "wikilink", raw: m[0], embed: m[1] === "!", target: raw.split("#")[0], text: m[3]?.trim() ?? raw };
  },
  renderer(token) {
    // ![[image.png]] / ![[image.png|300]]: show the image; other embeds stay links for now.
    if (token.embed && IMAGE_EXT.test(token.target)) {
      const width = /^\d+(?=x\d+$|$)/.exec(token.text)?.[0];
      return img(attachmentUrl(token.target), token.target.split("/").pop()!, width);
    }
    const href = escapeHtml(noteHref(import.meta.env.BASE_URL, token.target));
    return `<a class="wikilink" data-target="${escapeHtml(token.target)}" href="${href}">${escapeHtml(token.text)}</a>`;
  },
};

// Inline Obsidian tag: "#" after whitespace or at the start, with at least one non-digit character.
const TAG_START = /(?:^|\s)#[\p{L}\p{N}_\-/]*[\p{L}_\-/]/u;
const TAG = /^#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/u;

const tag: TokenizerExtension & RendererExtension = {
  name: "tag",
  level: "inline",
  start(src: string) {
    const m = TAG_START.exec(src);
    return m ? m.index + m[0].indexOf("#") : undefined;
  },
  tokenizer(src: string) {
    const m = TAG.exec(src);
    if (!m) return undefined;
    return { type: "tag", raw: m[0], tag: m[1].replace(/\/+$/, "") };
  },
  renderer(token) {
    return `<a class="tag-link" data-tag="${escapeHtml(token.tag)}" href="#">#${escapeHtml(token.tag)}</a>`;
  },
};

const marked = new Marked({ gfm: true, extensions: [wikilink, tag] });

// Obsidian callout header at the start of a blockquote: "[!type]" with optional fold marker and title.
const CALLOUT = /^<p>\[!([\w-]+)\][+-]?[ \t]*([^\n<]*)(\n|<\/p>\n?)/;

marked.use({
  renderer: {
    // Drop raw HTML from notes; notes are rendered as Markdown only.
    html: ({ text }) => escapeHtml(text),
    // Mermaid diagrams render client-side (see Prose); keep the source as a placeholder.
    code({ text, lang }) {
      if (lang?.trim().toLowerCase() !== "mermaid") return false;
      return `<div class="mermaid-block" data-mermaid="${escapeHtml(text)}"><pre class="mermaid-src">${escapeHtml(text)}</pre></div>\n`;
    },
    // Links to other sites open in a new tab (rel keeps that page from reaching back into the app).
    link({ href, title, tokens }) {
      if (!/^https?:\/\//i.test(href)) return false;
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(href)}"${t} target="_blank" rel="noopener noreferrer">${this.parser.parseInline(tokens)}</a>`;
    },
    image({ href, text }) {
      if (/^(https?:|data:)/i.test(href)) return img(href, text);
      let target = href;
      try {
        target = decodeURI(href);
      } catch {
        // keep as written
      }
      return img(attachmentUrl(target), text);
    },
    blockquote({ tokens }) {
      const inner = this.parser.parse(tokens);
      const m = CALLOUT.exec(inner);
      if (!m) return `<blockquote>\n${inner}</blockquote>\n`;
      const type = m[1].toLowerCase();
      const title = m[2].trim() || type.charAt(0).toUpperCase() + type.slice(1);
      // If the header shared a paragraph with body text, reopen that paragraph.
      const body = (m[3] === "\n" ? "<p>" : "") + inner.slice(m[0].length);
      return `<div class="callout callout-${type}">\n<div class="callout-title">${title}</div>\n${body}</div>\n`;
    },
  },
});

const PLAIN_LANGS = new Set(["", "text", "txt", "ascii", "plain", "plaintext"]);
// Arrows, box-drawing characters, "+---" connectors, or rows that are just "|" / "v".
const DRAWING = /-->|->|<-|[\u2190-\u21ff\u2500-\u257f\u25b2-\u25bc]|\+-{2,}|^\s*[|v]\s*$/m;
const IMAGE_MARKDOWN = /!\[[^\]]*\]\(|!\[\[[^\]]+\.(png|jpe?g|gif|webp|avif|svg|bmp)(\|[^\]]*)?\]\]/i;

type Token = ReturnType<typeof marked.lexer>[number];

const isGraph = (t: Token) =>
  (t.type === "code" && (t as { lang?: string }).lang?.trim().toLowerCase() === "mermaid") ||
  (t.type !== "code" && IMAGE_MARKDOWN.test(t.raw));

/**
 * Drop plain-text drawings that the same section also shows as a graph (Mermaid or image): notes
 * often keep an ASCII fallback for viewers without diagrams, which the web app doesn't need.
 */
function withoutTextFallbacks(tokens: Token[]): Token[] {
  return tokens.filter((t, i) => {
    if (t.type !== "code") return true;
    const { lang = "", text } = t as { lang?: string; text: string };
    if (!PLAIN_LANGS.has(lang.trim().toLowerCase()) || !DRAWING.test(text)) return true;
    for (const next of tokens.slice(i + 1)) {
      if (next.type === "heading") return true;
      if (isGraph(next)) return false;
    }
    return true;
  });
}

export function renderMarkdown(body: string, ctx: { notePath?: string } = {}): string {
  currentNote = ctx.notePath ?? "";
  const tokens = marked.lexer(body);
  return marked.parser(Object.assign(withoutTextFallbacks(tokens), { links: tokens.links }));
}
