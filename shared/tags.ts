import { parseProperties, splitFrontmatter } from "./frontmatter.ts";

/** Remove fenced code blocks and inline code spans, which never contain tags or links. */
export function stripCode(markdown: string): string {
  return markdown.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
}

// Obsidian tags: "#" after whitespace or line start, letters/digits/_/-/ with at least one non-digit.
const INLINE_TAG = /(?:^|\s)#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;

/** All tags of a note: frontmatter `tags` first, then inline #tags, without duplicates. */
export function noteTags(content: string): string[] {
  const { frontmatter, body } = splitFrontmatter(content);
  const inline = [...stripCode(body).matchAll(INLINE_TAG)].map((m) => m[1].replace(/\/+$/, ""));
  return [...new Set([...parseProperties(frontmatter).tags, ...inline].filter(Boolean))];
}
