import { useEffect, useRef, useState } from "react";
import { api, type Account, type SearchHit, type TreeNode } from "./api.ts";
import { Icon } from "./icons.tsx";
import { findFolder, folderPaths, folderStats } from "./notes.ts";
import { useUI } from "./ui.tsx";

interface Props {
  tree: TreeNode | null;
  category: string;
  notePath: string | null;
  onSelectCategory: (path: string) => void;
  onOpenNote: (path: string) => void;
  onChanged: () => void;
  onHome: () => void;
  /** A category was renamed/moved (`to` set) or deleted (`to` null). */
  onCategoryChanged: (from: string, to: string | null) => void;
  due: number;
  reviewing: boolean;
  onReview: () => void;
  onReviewCategory: (category: string) => void;
  browsingTags: boolean;
  onTags: () => void;
  viewingGraph: boolean;
  onGraph: () => void;
  viewingSettings: boolean;
  onSettings: () => void;
  viewingStats: boolean;
  onStats: () => void;
  account: Account | null;
}

const ancestors = (path: string) => path.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"));

export function Sidebar(p: Props) {
  const ui = useUI();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Keep the selected category (and the open note's folder) expanded.
  useEffect(() => {
    if (p.category) setOpen((o) => new Set([...o, ...ancestors(p.category)]));
  }, [p.category]);

  useEffect(() => {
    if (!query.trim()) return setHits(null);
    const t = setTimeout(() => api.search(query).then(setHits, (e) => ui.toast(e.message, "error")), 200);
    return () => clearTimeout(t);
  }, [query]);

  // Close the category menu on outside click or Escape.
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest(".cat-menu, .row-more")) setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  // Cmd/Ctrl+K focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = (path: string) => {
    const next = new Set(open);
    if (next.has(path) && path === p.category) next.delete(path);
    else next.add(path);
    setOpen(next);
    p.onSelectCategory(path);
  };

  const inside = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
  const locationField = (label: string, exclude?: string) => ({
    name: "location",
    label,
    initial: p.category,
    options: [
      ["", "Library root"] as [string, string],
      ...(p.tree ? folderPaths(p.tree) : [])
        .filter((f) => !exclude || (f !== exclude && !f.startsWith(`${exclude}/`)))
        .map((f): [string, string] => [f, f.split("/").join(" / ")]),
    ],
  });

  const newCategory = async () => {
    const v = await ui.form({
      title: "New category",
      confirm: "Create",
      fields: [{ name: "name", label: "Name", placeholder: "e.g. Rust" }, locationField("Location")],
    });
    if (!v) return;
    try {
      const { path } = await api.createCategory(inside(v.location, v.name));
      p.onSelectCategory(path);
      p.onChanged();
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const newNote = async () => {
    const v = await ui.form({
      title: "New note",
      confirm: "Create",
      fields: [{ name: "title", label: "Title", placeholder: "Note title" }, locationField("Category")],
    });
    if (!v) return;
    const { title, location } = v;
    const created = new Date().toISOString().slice(0, 10);
    const tag = location ? location.split("/").pop()!.replace(/\s+/g, "-") : "";
    const content = `---\ntags: [${tag}]\ncreated: ${created}\n---\n# ${title}\n\n`;
    try {
      const { path } = await api.create(inside(location, `${title}.md`), content); // never overwrite an existing note
      p.onChanged();
      p.onOpenNote(path);
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  // ---- Category management (⋯ menu) ----

  const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
  const nameOf = (path: string) => path.split("/").pop()!;
  const siblingsOf = (path: string) =>
    (findFolder(p.tree!, parentOf(path))?.children ?? []).filter((c) => c.type === "folder").map((c) => c.name);

  const run = async (action: () => Promise<string | void>) => {
    setMenu(null);
    try {
      const message = await action();
      p.onChanged();
      if (message) ui.toast(message);
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const committed = (commit: string | null) => (commit ? ` (commit ${commit})` : "");
  const linksUpdated = (n: number) => (n ? `, updated links in ${n} ${n === 1 ? "note" : "notes"}` : "");

  const renameCategory = (path: string) =>
    run(async () => {
      const v = await ui.form({ title: `Rename "${nameOf(path)}"`, confirm: "Rename", fields: [{ name: "name", label: "New name", initial: nameOf(path) }] });
      if (!v || v.name === nameOf(path)) return;
      const r = await api.moveCategory(path, inside(parentOf(path), v.name));
      p.onCategoryChanged(path, r.path);
      return `Renamed to "${v.name}"${linksUpdated(r.updatedNotes.length)}${committed(r.commit)}`;
    });

  const moveCategory = (path: string) =>
    run(async () => {
      const field = locationField("Move into", path);
      field.initial = parentOf(path);
      const v = await ui.form({ title: `Move "${nameOf(path)}"`, confirm: "Move", fields: [field] });
      if (!v || v.location === parentOf(path)) return;
      const r = await api.moveCategory(path, inside(v.location, nameOf(path)));
      p.onCategoryChanged(path, r.path);
      setOpen((o) => new Set([...o, ...ancestors(r.path)]));
      return `Moved to ${v.location || "the library root"}${linksUpdated(r.updatedNotes.length)}${committed(r.commit)}`;
    });

  const shift = (path: string, by: -1 | 1) =>
    run(async () => {
      const names = siblingsOf(path);
      const i = names.indexOf(nameOf(path));
      const j = i + by;
      if (i < 0 || j < 0 || j >= names.length) return;
      [names[i], names[j]] = [names[j], names[i]];
      await api.setCategoryOrder(parentOf(path), names);
    });

  const deleteCategory = (node: TreeNode) =>
    run(async () => {
      const { notes, folders } = folderStats(node);
      const ok = await ui.confirm({
        title: `Delete "${node.name}"?`,
        body: notes
          ? `It contains ${notes} ${notes === 1 ? "note" : "notes"}${folders ? ` in ${folders + 1} folders` : ""}. Everything moves to the vault's .trash folder, so you can recover it.`
          : "This category is empty.",
        confirm: "Delete",
        danger: true,
      });
      if (!ok) return;
      const r = await api.deleteCategory(node.path);
      p.onCategoryChanged(node.path, null);
      return r.trashedTo ? `Moved "${node.name}" to trash${committed(r.commit)}` : `Deleted "${node.name}"`;
    });

  const renderMenu = (n: TreeNode) => {
    const names = siblingsOf(n.path);
    const i = names.indexOf(n.name);
    return (
      <div className="cat-menu" role="menu" aria-label={`${n.name} actions`}>
        <button
          role="menuitem"
          onClick={() => {
            setMenu(null);
            p.onReviewCategory(n.path);
          }}
        >
          <Icon name="cards" size={16} /> Review this category
        </button>
        <button role="menuitem" onClick={() => renameCategory(n.path)}>
          <Icon name="edit" size={16} /> Rename
        </button>
        <button role="menuitem" onClick={() => moveCategory(n.path)}>
          <Icon name="move" size={16} /> Move to…
        </button>
        <button role="menuitem" disabled={i <= 0} onClick={() => shift(n.path, -1)}>
          <Icon name="up" size={16} /> Move up
        </button>
        <button role="menuitem" disabled={i < 0 || i >= names.length - 1} onClick={() => shift(n.path, 1)}>
          <Icon name="down" size={16} /> Move down
        </button>
        <button role="menuitem" className="danger" onClick={() => deleteCategory(n)}>
          <Icon name="trash" size={16} /> Delete
        </button>
      </div>
    );
  };

  const renderNode = (n: TreeNode, depth: number) => {
    const pad = { paddingLeft: 12 + depth * 16 };
    if (n.type === "note") {
      return (
        <button
          key={n.path}
          className={`row note ${n.path === p.notePath ? "active" : ""}`}
          style={pad}
          onClick={() => p.onOpenNote(n.path)}
        >
          <Icon name="note" size={16} />
          <span className="row-label">{n.name}</span>
        </button>
      );
    }
    const isOpen = open.has(n.path);
    return (
      <div key={n.path} className="group">
        <div className={`row-wrap ${menu === n.path ? "menu-open" : ""}`}>
          <button
            className={`row folder ${n.path === p.category ? "selected" : ""}`}
            style={pad}
            onClick={() => toggle(n.path)}
            aria-expanded={isOpen}
          >
            <Icon name="chevron" size={14} className={`caret ${isOpen ? "open" : ""}`} />
            <span className="row-label">{n.name}</span>
            <span className="count">{folderStats(n).notes}</span>
          </button>
          <button
            className="row-more"
            aria-label={`Manage ${n.name}`}
            aria-haspopup="menu"
            aria-expanded={menu === n.path}
            onClick={() => setMenu(menu === n.path ? null : n.path)}
          >
            <Icon name="more" size={18} />
          </button>
          {menu === n.path && renderMenu(n)}
        </div>
        {isOpen && <div className="children">{n.children?.map((c) => renderNode(c, depth + 1))}</div>}
      </div>
    );
  };

  return (
    <aside className="pane sidebar">
      <button className="brand" onClick={p.onHome} aria-label="Knowledge Steward home">
        <img className="brand-mark" src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" aria-hidden="true" />
        <span className="brand-name">Knowledge Steward</span>
      </button>

      <label className="searchbox">
        <Icon name="search" size={16} />
        <input
          ref={searchRef}
          type="search"
          placeholder="Search notes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <kbd className="only-wide">⌘K</kbd>
      </label>

      <div className="nav-entries">
        <button className={`nav-entry ${p.reviewing ? "active" : ""}`} onClick={p.onReview}>
          <Icon name="cards" size={16} />
          <span className="row-label">Review</span>
          {p.due > 0 && <span className="badge">{p.due}</span>}
        </button>
        <button className={`nav-entry ${p.browsingTags ? "active" : ""}`} onClick={p.onTags}>
          <Icon name="tag" size={16} />
          <span className="row-label">Tags</span>
        </button>
        <button className={`nav-entry ${p.viewingGraph ? "active" : ""}`} onClick={p.onGraph}>
          <Icon name="graph" size={16} />
          <span className="row-label">Graph</span>
        </button>
        <button className={`nav-entry ${p.viewingStats ? "active" : ""}`} onClick={p.onStats}>
          <Icon name="chart" size={16} />
          <span className="row-label">Stats</span>
        </button>
        <button className={`nav-entry ${p.viewingSettings ? "active" : ""}`} onClick={p.onSettings}>
          <Icon name="settings" size={16} />
          <span className="row-label">Settings</span>
        </button>
      </div>

      <div className="scope">
        <span>
          Adding to <b>{p.category || "root"}</b>
        </span>
        {p.category && (
          <button className="link" onClick={() => p.onSelectCategory("")}>
            reset
          </button>
        )}
      </div>
      <div className="side-actions">
        <button className="btn soft" onClick={newNote}>
          <Icon name="plus" size={16} /> Note
        </button>
        <button className="btn soft" onClick={newCategory}>
          <Icon name="folderPlus" size={16} /> Category
        </button>
      </div>

      <div className="tree" role="tree">
        {hits ? (
          hits.length ? (
            hits.map((h) => (
              <button key={h.path} className="hit" onClick={() => p.onOpenNote(h.path)}>
                <span className="hit-name">{h.name}</span>
                <span className="hit-path">{h.path.split("/").slice(0, -1).join(" / ") || "root"}</span>
                <span className="hit-snippet">{h.snippet}</span>
              </button>
            ))
          ) : (
            <p className="muted pad">No notes match "{query}".</p>
          )
        ) : (
          p.tree?.children?.map((c) => renderNode(c, 0))
        )}
      </div>

      {p.account && (
        <div className="account">
          <span className="avatar" aria-hidden="true">
            {(p.account.email ?? (p.account.auth === "token" ? "T" : "L")).charAt(0).toUpperCase()}
          </span>
          <span className="account-email" title={p.account.email ?? undefined}>
            {p.account.email ?? (p.account.auth === "token" ? "Signed in with token" : "Local, no login")}
          </span>
          {p.account.logoutUrl && (
            <a className="btn ghost sm" href={p.account.logoutUrl}>
              <Icon name="logout" size={15} /> Log out
            </a>
          )}
          {p.account.auth === "token" && (
            <button className="btn ghost sm" onClick={() => api.logout().finally(() => window.location.reload())}>
              <Icon name="logout" size={15} /> Log out
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
