import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { api } from "./api.ts";
import { renderMarkdown } from "./markdown.ts";
import { Prose } from "./Prose.tsx";
import { parseProperties, splitFrontmatter } from "../../shared/frontmatter.ts";
import { breadcrumbs, movedNotePath, noteTitle } from "./notes.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { NoteCards } from "./NoteCards.tsx";
import { Backlinks } from "./Backlinks.tsx";
import { useAssistant } from "./assistant.tsx";
import { History } from "./History.tsx";
import { ExportMenu } from "./ExportMenu.tsx";

interface Props {
  path: string;
  version: number;
  vaultVersion: number;
  onOpenNote: (path: string) => void;
  onOpenCategory: (path: string) => void;
  onSaved: () => void;
  onDeleted: () => void;
  onExpand: () => void;
  onCardsChanged: () => void;
  onOpenTag: (tag: string) => void;
  onOpenGraph: () => void;
  /** All category paths, for moving the note. */
  folders: string[];
  /** The note was renamed or moved to `path`. */
  onMoved: (path: string) => void;
}

export function NoteView({
  path,
  version,
  vaultVersion,
  onOpenNote,
  onOpenCategory,
  onSaved,
  onDeleted,
  onExpand,
  onCardsChanged,
  onOpenTag,
  onOpenGraph,
  folders,
  onMoved,
}: Props) {
  const ui = useUI();
  const assistant = useAssistant();
  const [content, setContent] = useState<string | null>(null);
  const renderedRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // Content the draft was started from; differs from `content` if the file changed on disk meanwhile.
  const [editBase, setEditBase] = useState<string | null>(null);
  const [generateRequest, setGenerateRequest] = useState(0);
  const [showHistory, setShowHistory] = useState(false);
  const stale = draft !== null && editBase !== content;

  const startEdit = () => {
    setDraft(content);
    setEditBase(content);
  };
  const cancelEdit = () => {
    setDraft(null);
    setEditBase(null);
  };

  useEffect(() => {
    api.note(path).then((n) => setContent(n.content), (e) => ui.toast(e.message, "error"));
  }, [path, version]);

  const { tags, props, html } = useMemo(() => {
    const { frontmatter, body } = splitFrontmatter(content ?? "");
    // The title is shown from the file name; drop a leading H1 that repeats it.
    const title = noteTitle(path);
    const trimmed = body.replace(/^\s*#\s+(.+)\n?/, (m, h: string) => (h.trim() === title ? "" : m));
    return { ...parseProperties(frontmatter), html: renderMarkdown(trimmed, { notePath: path }) };
  }, [content, path]);

  const onClick = async (e: MouseEvent) => {
    const tagLink = (e.target as HTMLElement).closest("a.tag-link") as HTMLElement | null;
    if (tagLink) {
      e.preventDefault();
      return onOpenTag(tagLink.dataset.tag!);
    }
    const a = (e.target as HTMLElement).closest("a.wikilink") as HTMLElement | null;
    if (!a) return;
    e.preventDefault();
    const target = a.dataset.target!;
    const { path: resolved } = await api.resolve(target);
    if (resolved) onOpenNote(resolved);
    else ui.toast(`No note named "${target}" yet. Ask ${assistant.name} to create it.`);
  };

  const save = async () => {
    if (draft === null) return;
    try {
      await api.save(path, draft);
      setContent(draft);
      cancelEdit();
      onSaved();
      ui.toast("Saved");
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const move = async () => {
    const location = path.split("/").slice(0, -1).join("/");
    const v = await ui.form({
      title: `Rename or move "${noteTitle(path)}"`,
      confirm: "Save",
      fields: [
        { name: "name", label: "Name", initial: noteTitle(path) },
        {
          name: "location",
          label: "Category",
          initial: location,
          options: [["", "Library root"], ...folders.map((f): [string, string] => [f, f.split("/").join(" / ")])],
        },
      ],
    });
    if (!v || !v.name.trim()) return;
    const to = movedNotePath(v.location, v.name);
    if (to === path) return;
    try {
      const r = await api.moveNote(path, to);
      onMoved(r.path);
      const links = r.updatedNotes.filter((n) => n !== r.path).length;
      ui.toast(
        `Saved as ${r.path}${links ? `, updated links in ${links} ${links === 1 ? "note" : "notes"}` : ""}${r.commit ? ` (commit ${r.commit})` : ""}`,
      );
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const remove = async () => {
    const ok = await ui.confirm({
      title: `Delete "${noteTitle(path)}"?`,
      body: "The note moves to the vault's .trash folder, so you can still recover it.",
      confirm: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.remove(path);
      onDeleted();
      ui.toast(`Moved "${noteTitle(path)}" to trash`);
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  if (content === null) {
    return (
      <div className="page">
        <div className="skeleton title" />
        <div className="skeleton line" />
        <div className="skeleton line short" />
      </div>
    );
  }

  return (
    <div className="page note">
      <nav className="crumbs" aria-label="Category">
        <button className="link" onClick={() => onOpenCategory("")}>
          Library
        </button>
        {breadcrumbs(path).map((c) => (
          <span key={c.path}>
            <span className="crumb-sep">/</span>
            <button className="link" onClick={() => onOpenCategory(c.path)}>
              {c.name}
            </button>
          </span>
        ))}
      </nav>

      <h1 className="note-title">{noteTitle(path)}</h1>

      {(tags.length > 0 || props.length > 0) && (
        <div className="meta">
          {tags.map((t) => (
            <button key={t} className="tag" onClick={() => onOpenTag(t)}>
              #{t}
            </button>
          ))}
          {props.map(([k, v]) => (
            <span key={k} className="prop">
              <span className="prop-key">{k}</span> {v}
            </span>
          ))}
        </div>
      )}

      <div className="note-actions">
        {draft === null ? (
          <>
            <button className="btn soft" onClick={startEdit}>
              <Icon name="edit" size={16} /> Edit
            </button>
            <button className="btn soft accent" onClick={onExpand}>
              <Icon name="spark" size={16} /> Expand with {assistant.name}
            </button>
            <button className="btn soft" onClick={() => setGenerateRequest((n) => n + 1)}>
              <Icon name="cards" size={16} /> Generate cards
            </button>
            <button className="btn soft" onClick={onOpenGraph}>
              <Icon name="graph" size={16} /> Graph
            </button>
            <button className="btn soft" onClick={() => setShowHistory(true)}>
              <Icon name="history" size={16} /> History
            </button>
            <button className="btn soft" onClick={move}>
              <Icon name="move" size={16} /> Rename / move
            </button>
            {content !== null && (
              <ExportMenu path={path} content={content} getRendered={() => renderedRef.current?.querySelector(".prose") ?? null} />
            )}
            <div className="grow" />
            <button className="icon-btn danger" aria-label="Delete note" title="Delete note" onClick={remove}>
              <Icon name="trash" />
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" onClick={save}>
              <Icon name="check" size={16} /> Save
            </button>
            <button className="btn ghost" onClick={cancelEdit}>
              Cancel
            </button>
          </>
        )}
      </div>

      {stale && (
        <div className="banner">
          This note changed on disk while you were editing. Saving will overwrite it.
          <button className="link" onClick={startEdit}>
            Discard my edits and reload
          </button>
        </div>
      )}

      {draft !== null ? (
        <textarea
          className="editor"
          value={draft}
          spellCheck
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              save();
            }
          }}
        />
      ) : (
        <div ref={renderedRef} className="rendered">
          <Prose as="article" className="prose" onClick={onClick} html={html} />
        </div>
      )}

      {showHistory && (
        <History
          path={path}
          onClose={() => setShowHistory(false)}
          onRestored={() => api.note(path).then((n) => setContent(n.content))}
        />
      )}

      {draft === null && <Backlinks path={path} version={vaultVersion} onOpenNote={onOpenNote} />}
      {draft === null && <NoteCards path={path} generateRequest={generateRequest} onCardsChanged={onCardsChanged} />}
    </div>
  );
}
