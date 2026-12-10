import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, posix, sep } from "node:path";
import { noteTags, stripCode } from "../shared/tags.ts";
import { splitFrontmatter } from "../shared/frontmatter.ts";

export class VaultError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface TreeNode {
  name: string;
  path: string;
  type: "folder" | "note";
  children?: TreeNode[];
}

export interface NoteRef {
  path: string;
  name: string;
}

export interface Backlink extends NoteRef {
  /** The line containing the link. */
  snippet: string;
}

export interface TagCount {
  tag: string;
  count: number;
}

const WIKILINK = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const MD_LINK = /\[[^\]]*\]\(([^)\s]+?\.md)(?:#[^)]*)?\)/g;

/** Resolve a wikilink target (name or partial path, without .md) against the vault's note paths. */
function resolveIn(paths: string[], target: string): string | null {
  const want = target.trim().replace(/\.md$/, "") + MD;
  return paths.find((p) => p === want) ?? paths.find((p) => p.endsWith(`/${want}`)) ?? null;
}

/** Link targets per line, outside code, as vault paths (wikilinks resolved, Markdown links made absolute). */
function outgoingLinks(content: string, from: string, paths: string[]): { path: string; line: string }[] {
  const out: { path: string; line: string }[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (/^(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const text = line.replace(/`[^`]*`/g, "");
    for (const m of text.matchAll(WIKILINK)) {
      const path = resolveIn(paths, m[1]);
      if (path) out.push({ path, line: line.trim() });
    }
    for (const m of text.matchAll(MD_LINK)) {
      let target: string;
      try {
        target = decodeURI(m[1]);
      } catch {
        continue;
      }
      const path = posix.normalize(posix.join(posix.dirname(from), target));
      if (paths.includes(path)) out.push({ path, line: line.trim() });
    }
  }
  return out;
}

export interface NoteStats {
  notes: number;
  words: number;
  /** Folders, including nested ones. */
  categories: number;
  /** Distinct tags. */
  tags: number;
  untagged: number;
  /** Distinct note-to-note links. */
  links: number;
  /** Notes with no links in or out. */
  orphans: NoteRef[];
  /** Per top-level folder ("" = library root), most notes first. */
  byCategory: { category: string; notes: number; words: number }[];
  mostLinked: (NoteRef & { count: number })[];
  largest: (NoteRef & { words: number })[];
  recent: (NoteRef & { modified: string })[];
  /** Notes by the (Monday-starting) week they were last edited, oldest first. */
  weekly: { week: string; count: number }[];
}

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const WORD = new RegExp(`[${CJK}]|[^\\s\\p{P}\\p{S}${CJK}]+(?:['’./_-][^\\s\\p{P}\\p{S}${CJK}]+)*`, "gu");

/** Words in Markdown text: Latin-style tokens (joined by ' . / _ -) count once, each CJK character counts once. */
export function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Monday of the week containing `d`, at local midnight. */
const weekStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));

export interface GraphNode {
  /** Note path. */
  id: string;
  name: string;
  /** Top-level folder, "" for the library root. */
  category: string;
  /** Number of distinct notes linked to or from this one. */
  links: number;
}

export interface Graph {
  nodes: GraphNode[];
  /** Undirected: each linked pair appears once, with source < target. */
  edges: { source: string; target: string }[];
}

export const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

const extOf = (p: string) => p.split(".").pop()!.toLowerCase();

/** Folder (Obsidian's usual name) where files attached in the assistant chat are stored. */
export const ATTACHMENTS_DIR = "attachments";
/** File types that can be attached: images, PDFs and plain text the assistant can read. */
export const UPLOAD_TYPES = new Set([...Object.keys(IMAGE_TYPES), "pdf", "txt", "md", "csv", "json"]);
const ATTACHMENT_PATH = new RegExp(`^${ATTACHMENTS_DIR}/[^/]+$`);

/** A normalized vault-relative path, or null if it escapes the vault or touches a hidden folder. */
function safeRel(p: string): string | null {
  const n = posix.normalize(p);
  if (n.startsWith("/") || n.split("/").some((s) => s === ".." || s === "" || s.startsWith("."))) return null;
  return n;
}

export interface FolderMove {
  path: string;
  /** Notes (at their new paths) whose links were rewritten. */
  updatedNotes: string[];
}

/** Apply `fn` to the parts of a Markdown line that are outside inline code spans. */
const outsideCode = (line: string, fn: (text: string) => string) =>
  line
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join("");

/**
 * Rewrite a note's links after files moved: `map` turns old vault paths into new ones. Wikilinks are
 * rewritten only if they would no longer resolve; relative Markdown links are recomputed from the
 * note's new folder. Code blocks and inline code are left untouched.
 */
function rewriteLinks(
  content: string,
  oldNote: string,
  newNote: string,
  oldPaths: string[],
  newPaths: string[],
  map: (p: string) => string,
): string {
  let inFence = false;
  return content
    .split("\n")
    .map((line) => {
      if (/^(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      return outsideCode(line, (text) =>
        text
          .replace(/(!?\[\[)([^\]|#]+)((?:#[^\]|]*)?(?:\|[^\]]*)?\]\])/g, (all, open, target: string, rest) => {
            const t = target.trim();
            if (!t.toLowerCase().endsWith(".md") && /\.[a-z0-9]+$/i.test(t)) {
              // attachment embed with a path
              const moved = map(t);
              return moved === t ? all : `${open}${moved}${rest}`;
            }
            const oldTarget = resolveIn(oldPaths, t);
            if (!oldTarget) return all;
            const newTarget = map(oldTarget);
            if (resolveIn(newPaths, t) === newTarget) return all;
            // Keep name-only links name-only when the new name is unambiguous (as Obsidian does).
            const name = newTarget.split("/").pop()!.slice(0, -MD.length);
            const written =
              !t.includes("/") && resolveIn(newPaths, name) === newTarget
                ? name
                : t.endsWith(MD)
                  ? newTarget
                  : newTarget.slice(0, -MD.length);
            return `${open}${written}${rest}`;
          })
          .replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (all, open, href: string, close) => {
            if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) return all;
            const [pathPart, fragment = ""] = href.split(/(?=#)/);
            let decoded: string;
            try {
              decoded = decodeURI(pathPart);
            } catch {
              return all;
            }
            const oldTarget = posix.normalize(posix.join(posix.dirname(oldNote), decoded));
            const rel = posix.relative(posix.dirname(newNote), map(oldTarget));
            if (rel === posix.normalize(decoded)) return all;
            const written = pathPart.includes("%") || rel.includes(" ") ? encodeURI(rel) : rel;
            return `${open}${written}${fragment}${close}`;
          }),
      );
    })
    .join("\n");
}

export interface SearchHit {
  path: string;
  name: string;
  snippet: string;
}

const MD = ".md";
const TRASH = ".trash";

export class Vault {
  constructor(public readonly root: string) {}

  /** Validate a vault-relative path and return its normalized form. */
  private clean(rel: string, kind: "note" | "folder"): string {
    if (!rel || isAbsolute(rel)) throw new VaultError(`Invalid path: ${rel}`);
    const norm = normalize(rel).split(sep).join("/").replace(/\/+$/, "");
    const parts = norm.split("/");
    if (parts.some((p) => p === ".." || p === "" || p.startsWith("."))) {
      throw new VaultError(`Invalid path: ${rel}`);
    }
    if (kind === "note" && !norm.endsWith(MD)) throw new VaultError(`Not a markdown note: ${rel}`);
    return norm;
  }

  /**
   * Folders (categories) and notes. Folders holding only non-note files, such as Obsidian
   * attachment folders, are left out; empty folders stay so new categories are visible.
   */
  async tree(): Promise<TreeNode> {
    type Walked = { node: TreeNode; hasNotes: boolean; hasOtherFiles: boolean };
    const walk = async (rel: string, name: string): Promise<Walked> => {
      const entries = await readdir(join(this.root, rel), { withFileTypes: true });
      const folders: TreeNode[] = [];
      const notes: TreeNode[] = [];
      let hasNotes = false;
      let hasOtherFiles = false;
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          const child = await walk(childRel, e.name);
          hasNotes ||= child.hasNotes;
          hasOtherFiles ||= child.hasOtherFiles;
          if (child.hasNotes || !child.hasOtherFiles) folders.push(child.node);
        } else if (e.isFile() && e.name.endsWith(MD)) {
          hasNotes = true;
          notes.push({ name: e.name.slice(0, -MD.length), path: childRel, type: "note" });
        } else if (e.isFile()) {
          hasOtherFiles = true;
        }
      }
      const byName = (a: TreeNode, b: TreeNode) => a.name.localeCompare(b.name);
      const node: TreeNode = { name, path: rel, type: "folder", children: [...folders.sort(byName), ...notes.sort(byName)] };
      return { node, hasNotes, hasOtherFiles };
    };
    return (await walk("", "")).node;
  }

  private async notePaths(): Promise<string[]> {
    const out: string[] = [];
    const collect = (n: TreeNode) => {
      if (n.type === "note") out.push(n.path);
      n.children?.forEach(collect);
    };
    collect(await this.tree());
    return out;
  }

  /** Validate a note path (throws VaultError) and return its normalized form. */
  notePath(rel: string): string {
    return this.clean(rel, "note");
  }

  async readNote(rel: string): Promise<string> {
    const p = this.clean(rel, "note");
    try {
      return await readFile(join(this.root, p), "utf8");
    } catch (e: any) {
      if (e.code === "ENOENT") throw new VaultError(`Note not found: ${p}`, 404);
      throw e;
    }
  }

  async writeNote(rel: string, content: string): Promise<string> {
    const p = this.clean(rel, "note");
    const parent = p.split("/").slice(0, -1).join("/");
    if (parent) await mkdir(join(this.root, parent), { recursive: true });
    await writeFile(join(this.root, p), content, "utf8");
    return p;
  }

  /** Create a note, failing with 409 instead of overwriting an existing one. */
  async createNote(rel: string, content: string): Promise<string> {
    const p = this.clean(rel, "note");
    const parent = p.split("/").slice(0, -1).join("/");
    if (parent) await mkdir(join(this.root, parent), { recursive: true });
    try {
      await writeFile(join(this.root, p), content, { encoding: "utf8", flag: "wx" });
    } catch (e: any) {
      if (e.code === "EEXIST") throw new VaultError(`A note already exists at ${p}`, 409);
      throw e;
    }
    return p;
  }

  /** Move a note into the vault's .trash folder (Obsidian's own trash), keeping its relative path. */
  async trashNote(rel: string): Promise<string> {
    const p = this.clean(rel, "note");
    const exists = (q: string) => access(join(this.root, q)).then(() => true, () => false);
    if (!(await exists(p))) throw new VaultError(`Note not found: ${p}`, 404);
    let dest = `${TRASH}/${p}`;
    if (await exists(dest)) dest = `${dest.slice(0, -MD.length)} ${Date.now()}${MD}`;
    await mkdir(join(this.root, dest, ".."), { recursive: true });
    await rename(join(this.root, p), join(this.root, dest));
    return dest;
  }

  async createCategory(rel: string): Promise<string> {
    const p = this.clean(rel, "folder");
    await mkdir(join(this.root, p), { recursive: true });
    return p;
  }

  /** Resolve an Obsidian wikilink target (name or partial path, without .md). */
  async resolveLink(target: string): Promise<string | null> {
    return resolveIn(await this.notePaths(), target);
  }

  private async allNotes(): Promise<{ path: string; name: string; content: string }[]> {
    const paths = await this.notePaths();
    return Promise.all(
      paths.map(async (p) => ({
        path: p,
        name: p.split("/").pop()!.slice(0, -MD.length),
        content: await readFile(join(this.root, p), "utf8"),
      })),
    );
  }

  /** Notes that link to `rel` (wikilinks, embeds or Markdown links), with the first linking line. */
  async backlinks(rel: string): Promise<Backlink[]> {
    const target = this.clean(rel, "note");
    const notes = await this.allNotes();
    const paths = notes.map((n) => n.path);
    const hits: Backlink[] = [];
    for (const n of notes) {
      if (n.path === target) continue;
      const link = outgoingLinks(n.content, n.path, paths).find((l) => l.path === target);
      if (link) hits.push({ path: n.path, name: n.name, snippet: link.line });
    }
    return hits.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Every tag in the vault with the number of notes using it (case-insensitive), most used first. */
  async tags(): Promise<TagCount[]> {
    const counts = new Map<string, TagCount>();
    for (const n of await this.allNotes()) {
      for (const tag of new Set(noteTags(n.content).map((t) => t.toLowerCase()))) {
        const c = counts.get(tag) ?? { tag, count: 0 };
        c.count++;
        counts.set(tag, c);
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  async stats(now = new Date()): Promise<NoteStats> {
    const notes = await this.allNotes();
    const paths = notes.map((n) => n.path);
    const tree = await this.tree();
    let folders = 0;
    const countFolders = (n: TreeNode) =>
      n.children?.forEach((c) => {
        if (c.type === "folder") {
          folders++;
          countFolders(c);
        }
      });
    countFolders(tree);

    const incoming = new Map<string, Set<string>>();
    const outgoing = new Map<string, Set<string>>();
    const tags = new Set<string>();
    const rows = await Promise.all(
      notes.map(async (n) => {
        const targets = new Set(outgoingLinks(n.content, n.path, paths).map((l) => l.path).filter((p) => p !== n.path));
        outgoing.set(n.path, targets);
        for (const t of targets) incoming.set(t, (incoming.get(t) ?? new Set()).add(n.path));
        const noteTagList = noteTags(n.content);
        noteTagList.forEach((t) => tags.add(t.toLowerCase()));
        return {
          path: n.path,
          name: n.name,
          words: countWords(stripCode(splitFrontmatter(n.content).body)),
          tagged: noteTagList.length > 0,
          modified: (await stat(join(this.root, n.path))).mtime,
        };
      }),
    );

    const byCategory = new Map<string, { category: string; notes: number; words: number }>();
    for (const r of rows) {
      const category = r.path.includes("/") ? r.path.split("/")[0] : "";
      const c = byCategory.get(category) ?? { category, notes: 0, words: 0 };
      c.notes++;
      c.words += r.words;
      byCategory.set(category, c);
    }

    const thisWeek = weekStart(now);
    const weekly = Array.from({ length: 12 }, (_, i) => ({
      week: dayKey(new Date(thisWeek.getFullYear(), thisWeek.getMonth(), thisWeek.getDate() - 7 * (11 - i))),
      count: 0,
    }));
    for (const r of rows) {
      const slot = weekly.find((w) => w.week === dayKey(weekStart(r.modified)));
      if (slot) slot.count++;
    }

    const ref = ({ path, name }: { path: string; name: string }): NoteRef => ({ path, name });
    return {
      notes: rows.length,
      words: rows.reduce((n, r) => n + r.words, 0),
      categories: folders,
      tags: tags.size,
      untagged: rows.filter((r) => !r.tagged).length,
      links: [...outgoing.values()].reduce((n, t) => n + t.size, 0),
      orphans: rows.filter((r) => !outgoing.get(r.path)?.size && !incoming.get(r.path)?.size).map(ref),
      byCategory: [...byCategory.values()].sort((a, b) => b.notes - a.notes || a.category.localeCompare(b.category)),
      mostLinked: rows
        .map((r) => ({ ...ref(r), count: incoming.get(r.path)?.size ?? 0 }))
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
        .slice(0, 5),
      largest: [...rows]
        .sort((a, b) => b.words - a.words || a.path.localeCompare(b.path))
        .slice(0, 5)
        .map((r) => ({ ...ref(r), words: r.words })),
      recent: [...rows]
        .sort((a, b) => b.modified.getTime() - a.modified.getTime())
        .slice(0, 5)
        .map((r) => ({ ...ref(r), modified: r.modified.toISOString() })),
      weekly,
    };
  }

  /** Every non-hidden file in the vault (any type), as vault-relative paths. */
  private async allFiles(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (rel: string) => {
      for (const e of await readdir(join(this.root, rel), { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) out.push(p);
      }
    };
    await walk("");
    return out;
  }

  /**
   * Resolve an image referenced from a note the way Obsidian does: as a vault path, relative to the
   * note's folder, or by file name anywhere in the vault. Only image files outside hidden folders.
   */
  async resolveAttachment(target: string, fromNote: string): Promise<string | null> {
    const t = target.trim().replace(/^\.\//, "");
    if (!IMAGE_TYPES[extOf(t)]) return null;
    const exists = (p: string) =>
      stat(join(this.root, p)).then(
        (st) => st.isFile(),
        () => false,
      );
    for (const candidate of [t, posix.join(posix.dirname(fromNote || "x"), t)]) {
      const rel = safeRel(candidate);
      if (rel && (await exists(rel))) return rel;
    }
    const name = t.split("/").pop()!;
    return (await this.allFiles()).find((p) => p.split("/").pop() === name) ?? null;
  }

  private async isDir(rel: string): Promise<boolean> {
    return stat(join(this.root, rel)).then(
      (st) => st.isDirectory(),
      () => false,
    );
  }

  /**
   * Rename or move a category folder to `to` (a full vault path), then rewrite links in every note
   * that the move would otherwise break.
   */
  async moveFolder(fromRel: string, toRel: string): Promise<FolderMove> {
    const from = this.clean(fromRel, "folder");
    const to = this.clean(toRel, "folder");
    if (to === from || to.startsWith(`${from}/`)) throw new VaultError("A category can't be moved into itself");
    if (!(await this.isDir(from))) throw new VaultError(`Category not found: ${from}`, 404);
    if (await stat(join(this.root, to)).then(() => true, () => false)) {
      throw new VaultError(`Something named "${to}" already exists`, 409);
    }

    const map = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    return { path: to, updatedNotes: await this.moveAndRelink(from, to, map) };
  }

  /**
   * Rename `from` to `to` on disk (file or folder), then rewrite links in every note that the move
   * would otherwise break; `map` turns old vault paths into new ones. Returns the rewritten notes.
   */
  private async moveAndRelink(from: string, to: string, map: (p: string) => string): Promise<string[]> {
    const notes = await this.allNotes();
    const oldPaths = notes.map((n) => n.path);
    const newPaths = oldPaths.map(map);

    const parent = to.split("/").slice(0, -1).join("/");
    if (parent) await mkdir(join(this.root, parent), { recursive: true });
    await rename(join(this.root, from), join(this.root, to));

    const updatedNotes: string[] = [];
    for (const n of notes) {
      const newPath = map(n.path);
      const next = rewriteLinks(n.content, n.path, newPath, oldPaths, newPaths, map);
      if (next !== n.content) {
        await writeFile(join(this.root, newPath), next, "utf8");
        updatedNotes.push(newPath);
      }
    }
    return updatedNotes;
  }

  /** Rename or move a note to `to` (a full vault path) and rewrite links that would break. */
  async moveNote(fromRel: string, toRel: string): Promise<FolderMove> {
    const from = this.clean(fromRel, "note");
    const to = this.clean(toRel, "note");
    if (from === to) throw new VaultError("The note already has that name");
    const exists = (p: string) => stat(join(this.root, p)).then(() => true, () => false);
    if (!(await exists(from))) throw new VaultError(`Note not found: ${from}`, 404);
    if (await exists(to)) throw new VaultError(`A note already exists at ${to}`, 409);
    return { path: to, updatedNotes: await this.moveAndRelink(from, to, (p) => (p === from ? to : p)) };
  }

  /** Delete a category: an empty folder is removed, one with content moves to .trash/. */
  async deleteFolder(rel: string): Promise<{ path: string; notes: number; trashedTo: string | null }> {
    const p = this.clean(rel, "folder");
    if (!(await this.isDir(p))) throw new VaultError(`Category not found: ${p}`, 404);
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(join(this.root, dir), { withFileTypes: true })) {
        const child = `${dir}/${e.name}`;
        if (e.isDirectory()) await walk(child);
        else if (e.name !== ".DS_Store") files.push(child);
      }
    };
    await walk(p);
    if (!files.length) {
      await rm(join(this.root, p), { recursive: true });
      return { path: p, notes: 0, trashedTo: null };
    }
    let dest = `${TRASH}/${p}`;
    if (await stat(join(this.root, dest)).then(() => true, () => false)) dest = `${dest} ${Date.now()}`;
    await mkdir(join(this.root, dest, ".."), { recursive: true });
    await rename(join(this.root, p), join(this.root, dest));
    return { path: p, notes: files.filter((f) => f.endsWith(MD)).length, trashedTo: dest };
  }

  /**
   * Store an uploaded file in attachments/ under a safe, unique name (never overwriting) and return
   * its vault path. Only images, PDFs and plain-text types are accepted.
   */
  async saveAttachment(originalName: string, data: Buffer): Promise<string> {
    const name = (originalName.split(/[\\/]/).pop() ?? "").replace(/[:*?"<>|#^[\]]/g, "-").trim();
    const dot = name.lastIndexOf(".");
    if (!name || name.startsWith(".") || dot <= 0) throw new VaultError(`Not an allowed file name: ${originalName}`);
    const stem = name.slice(0, dot);
    const ext = name.slice(dot + 1);
    if (!UPLOAD_TYPES.has(ext.toLowerCase())) {
      throw new VaultError(`Can't attach .${ext} files (allowed: ${[...UPLOAD_TYPES].join(", ")})`);
    }
    await mkdir(join(this.root, ATTACHMENTS_DIR), { recursive: true });
    for (let n = 0; ; n++) {
      const path = `${ATTACHMENTS_DIR}/${n ? `${stem}-${n}` : stem}.${ext}`;
      try {
        await writeFile(join(this.root, path), data, { flag: "wx" });
        return path;
      } catch (e: any) {
        if (e.code !== "EEXIST") throw e;
      }
    }
  }

  /** Whether `rel` is an existing file directly inside attachments/. */
  async isAttachment(rel: string): Promise<boolean> {
    if (!ATTACHMENT_PATH.test(rel) || safeRel(rel) !== rel) return false;
    return stat(join(this.root, rel)).then(
      (st) => st.isFile(),
      () => false,
    );
  }

  async removeAttachment(rel: string): Promise<void> {
    if (!ATTACHMENT_PATH.test(rel) || safeRel(rel) !== rel) throw new VaultError(`Not an attachment: ${rel}`);
    if (!(await this.isAttachment(rel))) throw new VaultError(`Attachment not found: ${rel}`, 404);
    await rm(join(this.root, rel));
  }

  /** Notes and the links between them, for the graph view. */
  async graph(): Promise<Graph> {
    const notes = await this.allNotes();
    const paths = notes.map((n) => n.path);
    const pairs = new Set<string>();
    const degree = new Map<string, number>();
    for (const n of notes) {
      for (const { path } of outgoingLinks(n.content, n.path, paths)) {
        if (path === n.path) continue;
        const [a, b] = [n.path, path].sort();
        const key = `${a}\n${b}`;
        if (pairs.has(key)) continue;
        pairs.add(key);
        degree.set(a, (degree.get(a) ?? 0) + 1);
        degree.set(b, (degree.get(b) ?? 0) + 1);
      }
    }
    return {
      nodes: notes
        .map((n) => ({
          id: n.path,
          name: n.name,
          category: n.path.includes("/") ? n.path.split("/")[0] : "",
          links: degree.get(n.path) ?? 0,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      edges: [...pairs].sort().map((k) => {
        const [source, target] = k.split("\n");
        return { source, target };
      }),
    };
  }

  /** Notes tagged `tag` or a nested tag under it (`tag/...`), like Obsidian's tag search. */
  async notesWithTag(tag: string): Promise<NoteRef[]> {
    const want = tag.replace(/^#/, "").toLowerCase();
    if (!want) return [];
    return (await this.allNotes())
      .filter((n) =>
        noteTags(n.content).some((t) => {
          const tag = t.toLowerCase();
          return tag === want || tag.startsWith(`${want}/`);
        }),
      )
      .map(({ path, name }) => ({ path, name }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async search(query: string, limit = 50): Promise<SearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const p of await this.notePaths()) {
      const name = p.split("/").pop()!.slice(0, -MD.length);
      const content = await readFile(join(this.root, p), "utf8");
      const idx = content.toLowerCase().indexOf(q);
      if (idx < 0 && !name.toLowerCase().includes(q)) continue;
      const snippet =
        idx < 0 ? content.slice(0, 120) : content.slice(Math.max(0, idx - 60), idx + q.length + 60);
      hits.push({ path: p, name, snippet: snippet.replace(/\s+/g, " ").trim() });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}
