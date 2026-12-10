import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { api, GRADES, type CategoryCount, type QueuedCard, type ReviewQueue } from "./api.ts";
import { renderMarkdown } from "./markdown.ts";
import { Prose } from "./Prose.tsx";
import { noteTitle } from "./notes.ts";
import { formatInterval } from "./review.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";

interface Props {
  onOpenNote: (path: string) => void;
  /** Called after each grade or deletion so the app can refresh its due count. */
  onProgress: () => void;
  onOpenSettings: () => void;
  /** Category to review ("" = everything). */
  category: string;
  onCategoryChange: (category: string) => void;
}

const categoryLabel = (c: string) => (c ? c.split("/").join(" / ") : "All categories");

const md = (text: string) => renderMarkdown(text);

export function Review({ onOpenNote, onProgress, onOpenSettings, category, onCategoryChange }: Props) {
  const ui = useUI();
  const [queue, setQueue] = useState<ReviewQueue | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [categories, setCategories] = useState<CategoryCount[]>([]);

  const load = useCallback(() => {
    setRevealed(false);
    api.reviewCategories().then(setCategories, () => {});
    return api.queue(category).then(setQueue, (e) => ui.toast(e.message, "error"));
  }, [ui, category]);

  useEffect(() => {
    load();
  }, [load]);

  const card: QueuedCard | undefined = queue?.cards[0];

  const next = async () => {
    setRevealed(false);
    const rest = queue!.cards.slice(1);
    // Refill from the server when the local batch runs out; "Again" cards come back within minutes.
    if (rest.length) setQueue({ ...queue!, cards: rest, counts: { ...queue!.counts, due: queue!.counts.due - 1 } });
    else await load();
  };

  const grade = async (g: number) => {
    if (!card || busy) return;
    setBusy(true);
    try {
      await api.reviewCard(card.id, g);
      setDone((d) => d + 1);
      onProgress();
      await next();
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!card) return;
    const ok = await ui.confirm({ title: "Delete this card?", body: card.front, confirm: "Delete", danger: true });
    if (!ok) return;
    try {
      await api.deleteCard(card.id);
      onProgress();
      await next();
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  // Keyboard: space/enter reveals, 1-4 grades.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!card || (e.target as HTMLElement).closest("input, textarea, [role=dialog]")) return;
      if (!revealed && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && ["1", "2", "3", "4"].includes(e.key)) {
        grade(Number(e.key));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onLinkClick = async (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a.wikilink") as HTMLElement | null;
    if (!a) return;
    e.preventDefault();
    const { path } = await api.resolve(a.dataset.target!);
    if (path) onOpenNote(path);
  };

  const allDue = categories.find((c) => c.category === "")?.due ?? 0;
  // Keep the chosen category in the list even if it has no cards (e.g. right after a move).
  const options = categories.some((c) => c.category === category) ? categories : [...categories, { category, due: 0, new: 0, total: 0 }];
  const picker = (
    <label className="review-picker">
      <span className="sr-only">Category to review</span>
      <select value={category} onChange={(e) => onCategoryChange(e.target.value)}>
        {options.map((c) => (
          <option key={c.category} value={c.category}>
            {"\u00a0\u00a0".repeat(c.category ? c.category.split("/").length - 1 : 0)}
            {categoryLabel(c.category)} ({c.due} due)
          </option>
        ))}
      </select>
    </label>
  );

  if (!queue) {
    return (
      <div className="page review">
        <div className="skeleton title" />
      </div>
    );
  }

  if (!card) {
    return (
      <div className="page review">
        <div className="review-top">
          <span className="eyebrow">Review</span>
          {picker}
        </div>
        <h1 className="display">
          {queue.counts.heldBack ? <>Daily limit reached.</> : done ? <>Done for now.</> : queue.counts.total ? <>Nothing due.</> : <>No cards yet.</>}
        </h1>
        {queue.counts.heldBack > 0 && (
          <p className="review-limit">
            {queue.counts.heldBack} more {queue.counts.heldBack === 1 ? "card is" : "cards are"} due but over today's limit. They'll
            come up tomorrow, or{" "}
            <button className="link" onClick={onOpenSettings}>
              raise the limit in Settings
            </button>
            .
          </p>
        )}
        <p className="muted review-sub">
          {done
            ? `You reviewed ${done} ${done === 1 ? "card" : "cards"}. FSRS will bring each back just before you'd forget it.`
            : queue.counts.total
              ? `All ${queue.counts.total} cards are scheduled for later.`
              : 'Open a note and press "Generate cards" to start building your review deck.'}
        </p>
        {category && allDue > 0 && (
          <p className="review-other">
            {allDue} more {allDue === 1 ? "card is" : "cards are"} due in other categories.{" "}
            <button className="link" onClick={() => onCategoryChange("")}>
              Review all categories
            </button>
          </p>
        )}
        <button className="btn soft" onClick={load}>
          <Icon name="refresh" size={16} /> Check again
        </button>
      </div>
    );
  }

  const now = new Date();

  return (
    <div className="page review">
      <div className="review-top">
        <span className="eyebrow">Review</span>
        {picker}
        <span className="review-count">
          {queue.counts.due} due{queue.counts.new ? ` · ${queue.counts.new} new` : ""}
          {done ? ` · ${done} done` : ""}
          {queue.counts.heldBack ? ` · ${queue.counts.heldBack} over limit` : ""}
        </span>
      </div>

      <article className={`review-card ${revealed ? "revealed" : ""}`} key={card.id} onClick={onLinkClick}>
        <button className="review-source link" onClick={() => onOpenNote(card.notePath)}>
          <Icon name="note" size={14} /> {noteTitle(card.notePath)}
        </button>
        <Prose className="review-front prose" html={md(card.front)} />
        {revealed && (
          <>
            <hr className="review-rule" />
            <Prose className="review-back prose" html={md(card.back)} />
          </>
        )}
      </article>

      <div className="review-controls">
        {revealed ? (
          <div className="grades">
            {GRADES.map((g) => (
              <button key={g.grade} className={`grade grade-${g.key}`} disabled={busy} onClick={() => grade(g.grade)}>
                <span className="grade-label">{g.label}</span>
                <span className="grade-when">{formatInterval(now, card.intervals[g.key])}</span>
              </button>
            ))}
          </div>
        ) : (
          <button className="btn primary lg reveal" onClick={() => setRevealed(true)}>
            Show answer
          </button>
        )}
        <div className="review-aux">
          <span className="muted only-wide">{revealed ? "Keys 1-4 to grade" : "Space to reveal"}</span>
          <button className="link" onClick={remove}>
            Delete card
          </button>
        </div>
      </div>
    </div>
  );
}
