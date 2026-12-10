import type { TreeNode } from "./api.ts";
import { Icon } from "./icons.tsx";
import { folderStats } from "./notes.ts";
import { useAssistant } from "./assistant.tsx";

interface Props {
  tree: TreeNode | null;
  onOpenCategory: (path: string) => void;
  onAsk: () => void;
  onCreate: () => void;
  due: number;
  onReview: () => void;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Home({ tree, onOpenCategory, onAsk, onCreate, due, onReview }: Props) {
  const { name } = useAssistant();
  const stats = tree ? folderStats(tree) : null;
  const folders = tree?.children?.filter((c) => c.type === "folder") ?? [];

  return (
    <div className="page home">
      <p className="eyebrow">{greeting()}</p>
      <h1 className="display">
        Your library holds <em>{stats?.notes ?? "..."}</em> notes across <em>{stats?.folders ?? "..."}</em> categories.
      </h1>

      {due > 0 && (
        <button className="review-banner" onClick={onReview}>
          <Icon name="cards" />
          <span>
            <b>{due}</b> {due === 1 ? "card is" : "cards are"} due for review
          </span>
          <Icon name="chevron" size={16} />
        </button>
      )}

      <div className="home-actions">
        <button className="btn primary lg" onClick={onAsk}>
          <Icon name="spark" /> Ask your notes
        </button>
        <button className="btn soft lg" onClick={onCreate}>
          <Icon name="plus" /> Draft a note with {name}
        </button>
      </div>

      <h2 className="section-title">Categories</h2>
      <div className="cards">
        {folders.map((f, i) => {
          const s = folderStats(f);
          return (
            <button key={f.path} className="card" style={{ animationDelay: `${i * 40}ms` }} onClick={() => onOpenCategory(f.path)}>
              <span className="card-index">{String(i + 1).padStart(2, "0")}</span>
              <span className="card-name">{f.name}</span>
              <span className="card-meta">
                {s.notes} {s.notes === 1 ? "note" : "notes"}
                {s.folders > 0 && ` · ${s.folders} sub`}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
