import { useEffect, useState } from "react";
import { api, type Backlink } from "./api.ts";
import { Icon } from "./icons.tsx";

interface Props {
  path: string;
  /** Changes when the vault changes, so mentions refresh live. */
  version: number;
  onOpenNote: (path: string) => void;
}

/** "Linked mentions": notes that link to this one, with the line that links. */
export function Backlinks({ path, version, onOpenNote }: Props) {
  const [links, setLinks] = useState<Backlink[] | null>(null);

  useEffect(() => {
    api.backlinks(path).then(setLinks, () => setLinks([]));
  }, [path, version]);

  if (!links) return null;

  return (
    <section className="backlinks" aria-label="Linked mentions">
      <h2>
        <Icon name="link" /> Linked mentions <span className="muted">{links.length}</span>
      </h2>
      {links.length === 0 ? (
        <p className="muted small">No other notes link here yet.</p>
      ) : (
        links.map((l) => (
          <button key={l.path} className="mention" onClick={() => onOpenNote(l.path)}>
            <span className="mention-name">{l.name}</span>
            <span className="mention-path">{l.path.split("/").slice(0, -1).join(" / ") || "root"}</span>
            <span className="mention-snippet">{l.snippet}</span>
          </button>
        ))
      )}
    </section>
  );
}
