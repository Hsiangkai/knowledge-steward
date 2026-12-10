import { useEffect, useState } from "react";
import { api, type NoteRef, type TagCount } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";

interface Props {
  /** Selected tag, or null for the index of all tags. */
  tag: string | null;
  onOpenTag: (tag: string | null) => void;
  onOpenNote: (path: string) => void;
}

export function Tags({ tag, onOpenTag, onOpenNote }: Props) {
  const ui = useUI();
  const [tags, setTags] = useState<TagCount[] | null>(null);
  const [notes, setNotes] = useState<NoteRef[] | null>(null);

  useEffect(() => {
    api.tags().then(setTags, (e) => ui.toast(e.message, "error"));
  }, []);

  useEffect(() => {
    setNotes(null);
    if (tag) api.tagNotes(tag).then(setNotes, (e) => ui.toast(e.message, "error"));
  }, [tag]);

  if (tag) {
    const children = (tags ?? []).filter((t) => t.tag.startsWith(`${tag.toLowerCase()}/`));
    return (
      <div className="page tags">
        <nav className="crumbs">
          <button className="link" onClick={() => onOpenTag(null)}>
            All tags
          </button>
        </nav>
        <h1 className="note-title tag-title">#{tag}</h1>
        {children.length > 0 && (
          <div className="tag-cloud sub">
            {children.map((t) => (
              <button key={t.tag} className="tag-chip" onClick={() => onOpenTag(t.tag)}>
                #{t.tag} <span className="count">{t.count}</span>
              </button>
            ))}
          </div>
        )}
        <p className="muted">{notes ? `${notes.length} ${notes.length === 1 ? "note" : "notes"}` : "Loading..."}</p>
        <div className="tag-notes">
          {notes?.map((n) => (
            <button key={n.path} className="mention" onClick={() => onOpenNote(n.path)}>
              <span className="mention-name">{n.name}</span>
              <span className="mention-path">{n.path.split("/").slice(0, -1).join(" / ") || "root"}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const max = Math.max(1, ...(tags ?? []).map((t) => t.count));
  return (
    <div className="page tags">
      <p className="eyebrow">Tags</p>
      <h1 className="display">{tags ? <>{tags.length} tags across your notes.</> : <>Gathering tags...</>}</h1>
      {tags && tags.length === 0 && (
        <p className="muted">
          No tags yet. Add <code>tags: [topic]</code> to a note's frontmatter, or write <code>#topic</code> in its text.
        </p>
      )}
      <div className="tag-cloud">
        {tags?.map((t) => (
          <button
            key={t.tag}
            className="tag-chip"
            style={{ fontSize: `${13 + Math.round((t.count / max) * 7)}px` }}
            onClick={() => onOpenTag(t.tag)}
          >
            <Icon name="tag" size={13} /> {t.tag} <span className="count">{t.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
