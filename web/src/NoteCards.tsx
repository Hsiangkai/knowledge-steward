import { useEffect, useRef, useState } from "react";
import { api, type CardDraft, type Flashcard } from "./api.ts";
import { renderMarkdown } from "./markdown.ts";
import { Prose } from "./Prose.tsx";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { useAssistant } from "./assistant.tsx";

interface Props {
  path: string;
  /** Incremented by the note's "Generate cards" button to start a generation. */
  generateRequest: number;
  onCardsChanged: () => void;
}

const md = (text: string) => renderMarkdown(text);

/** Flashcards for one note: existing cards, and AI-generated drafts to accept or discard. */
export function NoteCards({ path, generateRequest, onCardsChanged }: Props) {
  const ui = useUI();
  const assistant = useAssistant();
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [drafts, setDrafts] = useState<CardDraft[] | null>(null);
  const [generating, setGenerating] = useState(false);
  const [showExisting, setShowExisting] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const draftsRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = () => api.cards(path).then(setCards, (e) => ui.toast(e.message, "error"));

  useEffect(() => {
    load();
    return () => abortRef.current?.abort();
  }, [path]);

  const generate = async () => {
    if (generating) return;
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setGenerating(true);
    setDrafts(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const { cards: fresh } = await api.generateCards(path, ac.signal);
      setDrafts(fresh);
      // Drafts aren't saved until confirmed: bring them into view and say so.
      ui.toast(`${fresh.length} draft ${fresh.length === 1 ? "card is" : "cards are"} ready: review, then add`);
      requestAnimationFrame(() => draftsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e: any) {
      if (e.name !== "AbortError") ui.toast(e.message, "error");
    } finally {
      setGenerating(false);
      abortRef.current = null;
    }
  };

  useEffect(() => {
    if (generateRequest > 0) generate();
  }, [generateRequest]);

  const accept = async () => {
    if (!drafts?.length) return;
    try {
      const added = await api.addCards(path, drafts);
      setDrafts(null);
      setCards((cs) => [...cs, ...added]);
      onCardsChanged();
      ui.toast(`Added ${added.length} ${added.length === 1 ? "card" : "cards"} to your review queue`);
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const remove = async (card: Flashcard) => {
    const ok = await ui.confirm({ title: "Delete this card?", body: card.front, confirm: "Delete", danger: true });
    if (!ok) return;
    try {
      await api.deleteCard(card.id);
      setCards((cs) => cs.filter((c) => c.id !== card.id));
      onCardsChanged();
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  return (
    <section className="note-cards" ref={sectionRef} aria-label="Flashcards">
      <div className="note-cards-head">
        <h2>
          <Icon name="cards" /> Flashcards
        </h2>
        <span className="muted">{cards.length ? `${cards.length} in review` : "none yet"}</span>
        <div className="grow" />
        {generating ? (
          <button className="btn ghost sm" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        ) : (
          <button className="btn soft sm accent" onClick={generate}>
            <Icon name="spark" size={14} /> {cards.length ? "Generate more" : "Generate cards"}
          </button>
        )}
      </div>

      {generating && (
        <div className="generating">
          <div className="thinking">
            <span />
            <span />
            <span />
          </div>
          {assistant.name} is reading the note and writing cards...
        </div>
      )}

      {drafts && (
        <div className="drafts" ref={draftsRef}>
          <div className="drafts-notice">
            <Icon name="cards" size={16} />
            <span>
              <b>
                {drafts.length} draft {drafts.length === 1 ? "card" : "cards"}, not saved yet.
              </b>{" "}
              Remove any you don't want, then add the rest. New cards are due right away.
            </span>
          </div>
          {drafts.length === 0 && <p className="muted">All drafts removed.</p>}
          {drafts.map((d, i) => (
            <div key={i} className="flashcard draft">
              <Prose className="fc-front prose small" html={md(d.front)} />
              <Prose className="fc-back prose small" html={md(d.back)} />
              <button
                className="icon-btn fc-remove"
                aria-label="Remove draft"
                onClick={() => setDrafts((ds) => ds!.filter((_, j) => j !== i))}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          ))}
          <div className="drafts-actions" role="group" aria-label="Confirm draft cards">
            <button className="btn primary" onClick={accept} disabled={!drafts.length}>
              <Icon name="check" size={16} /> Add {drafts.length} {drafts.length === 1 ? "card" : "cards"}
            </button>
            <button className="btn ghost" onClick={() => setDrafts(null)}>
              Discard
            </button>
          </div>
        </div>
      )}

      {cards.length > 0 && (
        <>
          <button className="link" onClick={() => setShowExisting((s) => !s)}>
            {showExisting ? "Hide cards" : `Show ${cards.length} ${cards.length === 1 ? "card" : "cards"}`}
          </button>
          {showExisting &&
            cards.map((c) => (
              <div key={c.id} className="flashcard">
                <Prose className="fc-front prose small" html={md(c.front)} />
                <Prose className="fc-back prose small" html={md(c.back)} />
                <div className="fc-meta">
                  {c.fsrs.reps ? `${c.fsrs.reps} reviews · due ${new Date(c.fsrs.due).toLocaleDateString()}` : "new"}
                </div>
                <button className="icon-btn danger fc-remove" aria-label="Delete card" onClick={() => remove(c)}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            ))}
        </>
      )}
    </section>
  );
}
