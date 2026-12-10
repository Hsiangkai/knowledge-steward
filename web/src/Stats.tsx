import { useEffect, useState } from "react";
import { api, type NoteStats, type ReviewStats } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";

interface Props {
  onOpenNote: (path: string) => void;
  onOpenCategory: (path: string) => void;
}

type Tab = "notes" | "review";

const fmt = new Intl.NumberFormat();
const dayLabel = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="tile">
      <span className="tile-label">{label}</span>
      <span className="tile-value">{typeof value === "number" ? fmt.format(value) : value}</span>
      {sub && <span className="tile-sub">{sub}</span>}
    </div>
  );
}

interface Bar {
  key: string;
  label: string;
  value: number;
  detail?: string;
}

/** Single-series column chart: thin columns, hover tooltip, sparse axis labels, and a table view. */
function Columns({ title, bars, unit, empty }: { title: string; bars: Bar[]; unit: string; empty?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...bars.map((b) => b.value));
  const total = bars.reduce((n, b) => n + b.value, 0);
  const ticks = new Set([0, Math.floor((bars.length - 1) / 2), bars.length - 1]);
  const peak = bars.reduce((best, b, i) => (b.value > bars[best].value ? i : best), 0);

  return (
    <figure className="chart">
      <figcaption>
        <span className="chart-title">{title}</span>
        <span className="chart-total">
          {fmt.format(total)} {unit}
        </span>
      </figcaption>
      {total === 0 && empty ? (
        <p className="chart-empty muted">{empty}</p>
      ) : (
        <div className="columns" onMouseLeave={() => setHover(null)}>
          {bars.map((b, i) => (
            <div
              key={b.key}
              className={`col ${hover === i ? "hover" : ""}`}
              onMouseEnter={() => setHover(i)}
              onTouchStart={() => setHover(i)}
            >
              <div className="col-bar" style={{ height: `${(b.value / max) * 100}%` }}>
                {b.value > 0 && i === peak && hover === null && <span className="col-label">{fmt.format(b.value)}</span>}
              </div>
              {ticks.has(i) && <span className="col-tick">{b.label}</span>}
              {hover === i && (
                <div className={`tooltip ${i > bars.length / 2 ? "left" : ""}`} role="status">
                  <b>{b.label}</b>
                  <span>
                    {fmt.format(b.value)} {unit}
                  </span>
                  {b.detail && <span className="muted">{b.detail}</span>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <details className="table-view">
        <summary>Table</summary>
        <table>
          <tbody>
            {bars.map((b) => (
              <tr key={b.key}>
                <td>{b.label}</td>
                <td className="num">{fmt.format(b.value)}</td>
                {b.detail !== undefined && <td className="muted">{b.detail}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function NoteList({ title, items, onOpen }: { title: string; items: { path: string; name: string; meta: string }[]; onOpen: (p: string) => void }) {
  return (
    <section className="stat-list">
      <h3>{title}</h3>
      {items.length === 0 ? (
        <p className="muted small">None.</p>
      ) : (
        items.map((n) => (
          <button key={n.path} className="stat-row" onClick={() => onOpen(n.path)}>
            <span className="stat-row-name">{n.name}</span>
            <span className="stat-row-meta">{n.meta}</span>
          </button>
        ))
      )}
    </section>
  );
}

export function Stats({ onOpenNote, onOpenCategory }: Props) {
  const ui = useUI();
  const [tab, setTab] = useState<Tab>("notes");
  const [notes, setNotes] = useState<NoteStats | null>(null);
  const [review, setReview] = useState<ReviewStats | null>(null);

  useEffect(() => {
    api.noteStats().then(setNotes, (e) => ui.toast(e.message, "error"));
    api.reviewStats(30).then(setReview, (e) => ui.toast(e.message, "error"));
  }, []);

  return (
    <div className="page stats">
      <p className="eyebrow">Statistics</p>
      <div className="segmented stats-tabs" role="tablist">
        {(["notes", "review"] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {t === "notes" ? "Notes" : "Review"}
          </button>
        ))}
      </div>

      {tab === "notes" &&
        (notes ? (
          <>
            <div className="tiles">
              <Tile label="Notes" value={notes.notes} sub={`${notes.categories} ${notes.categories === 1 ? "category" : "categories"}`} />
              <Tile label="Words" value={notes.words} sub={`${fmt.format(Math.round(notes.words / Math.max(1, notes.notes)))} per note`} />
              <Tile label="Tags" value={notes.tags} sub={`${notes.untagged} notes untagged`} />
              <Tile label="Links" value={notes.links} sub={`${notes.orphans.length} orphan notes`} />
            </div>

            <Columns
              title="Notes edited per week"
              unit="notes"
              bars={notes.weekly.map((w) => ({ key: w.week, label: dayLabel(w.week), value: w.count, detail: `week of ${dayLabel(w.week)}` }))}
            />

            <section className="chart">
              <div className="chart-title">Notes per category</div>
              <div className="hbars">
                {notes.byCategory.map((c) => {
                  const max = notes.byCategory[0]?.notes || 1;
                  return (
                    <button key={c.category || "(root)"} className="hbar" onClick={() => onOpenCategory(c.category)}>
                      <span className="hbar-label">{c.category || "Library root"}</span>
                      <span className="hbar-track">
                        <span className="hbar-fill" style={{ width: `${(c.notes / max) * 100}%` }} />
                      </span>
                      <span className="hbar-value">{c.notes}</span>
                      <span className="hbar-sub">{fmt.format(c.words)} words</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="stat-lists">
              <NoteList
                title="Most linked"
                items={notes.mostLinked.map((n) => ({ ...n, meta: `${n.count} ${n.count === 1 ? "link" : "links"} in` }))}
                onOpen={onOpenNote}
              />
              <NoteList title="Largest" items={notes.largest.map((n) => ({ ...n, meta: `${fmt.format(n.words)} words` }))} onOpen={onOpenNote} />
              <NoteList
                title="Recently edited"
                items={notes.recent.map((n) => ({ ...n, meta: new Date(n.modified).toLocaleDateString() }))}
                onOpen={onOpenNote}
              />
              <NoteList
                title={`Orphans (${notes.orphans.length})`}
                items={notes.orphans.slice(0, 8).map((n) => ({ ...n, meta: "no links" }))}
                onOpen={onOpenNote}
              />
            </div>
          </>
        ) : (
          <div className="skeleton title" />
        ))}

      {tab === "review" &&
        (review ? (
          <>
            <div className="tiles">
              <Tile label="Due today" value={review.forecast[0]?.count ?? 0} sub={`${review.reviews.today} reviewed today`} />
              <Tile label="Streak" value={`${review.reviews.streak} ${review.reviews.streak === 1 ? "day" : "days"}`} sub={`${fmt.format(review.reviews.total)} reviews in all`} />
              <Tile
                label="Retention"
                value={review.reviews.retention === null ? "–" : `${Math.round(review.reviews.retention * 100)}%`}
                sub="graduated cards, 30 days"
              />
              <Tile label="Cards" value={review.cards.total} sub={`${review.cards.mature} mature (21d+)`} />
            </div>

            <div className="stage-tiles" aria-label="Cards by stage">
              {(
                [
                  ["New", review.cards.new, "not yet studied"],
                  ["Learning", review.cards.learning, "short steps"],
                  ["Review", review.cards.review, "graduated"],
                  ["Relearning", review.cards.relearning, "lapsed"],
                ] as const
              ).map(([label, n, sub]) => (
                <div key={label} className="stage">
                  <span className="stage-value">{fmt.format(n)}</span>
                  <span className="stage-label">{label}</span>
                  <span className="tile-sub">{sub}</span>
                </div>
              ))}
            </div>

            <Columns
              title="Reviews per day"
              unit="reviews"
              empty="No reviews in the last 30 days yet."
              bars={review.reviews.daily.map((d) => ({
                key: d.date,
                label: dayLabel(d.date),
                value: d.count,
                detail: d.count ? `${d.again} again (${Math.round((d.again / d.count) * 100)}%)` : "",
              }))}
            />

            <Columns
              title="Due in the next 14 days"
              unit="cards"
              empty="Nothing scheduled in the next two weeks."
              bars={review.forecast.map((d, i) => ({ key: d.date, label: i === 0 ? "Today" : dayLabel(d.date), value: d.count }))}
            />
            <p className="muted small">
              <Icon name="cards" size={14} /> Review history is recorded from when statistics were added; earlier reviews only
              affect card schedules.
            </p>
          </>
        ) : (
          <div className="skeleton title" />
        ))}
    </div>
  );
}
