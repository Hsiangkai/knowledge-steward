/** Obsidian frontmatter helpers, shared by the server and the web UI. */

export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!m) return { frontmatter: "", body: content };
  return { frontmatter: m[1], body: content.slice(m[0].length) };
}

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "");
const splitList = (s: string) =>
  s
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map(unquote)
    .filter(Boolean);

/** Minimal YAML-frontmatter reader: tags (inline, block or comma list) plus flat scalar properties. */
export function parseProperties(frontmatter: string): { tags: string[]; props: [string, string][] } {
  const tags: string[] = [];
  const props: [string, string][] = [];
  let listKey: string | null = null;
  let listItems: string[] = [];

  const flush = () => {
    if (listKey === null) return;
    if (listKey === "tags") tags.push(...listItems);
    else props.push([listKey, listItems.join(", ")]);
    listKey = null;
    listItems = [];
  };

  for (const line of frontmatter.split(/\r?\n/)) {
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && listKey !== null) {
      listItems.push(unquote(item[1]));
      continue;
    }
    flush();
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    if (!value.trim()) {
      listKey = key;
      continue;
    }
    if (key === "tags") tags.push(...splitList(value));
    else props.push([key, value.trim().startsWith("[") ? splitList(value).join(", ") : unquote(value)]);
  }
  flush();
  return { tags: tags.map((t) => t.replace(/^#/, "")).filter(Boolean), props };
}
