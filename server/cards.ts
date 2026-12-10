import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  State,
  type Card as FsrsCard,
  type FSRS,
  type Grade as FsrsGrade,
} from "ts-fsrs";
import { VaultError } from "./vault.ts";

/** Review grades, numbered as in FSRS. */
export const Grade = { Again: 1, Hard: 2, Good: 3, Easy: 4 } as const;
export type Grade = (typeof Grade)[keyof typeof Grade];

/** FSRS scheduling state, with dates as ISO strings for JSON storage. */
export interface CardSchedule {
  due: string;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps: number;
  state: number;
  last_review?: string;
}

export interface StoredCard {
  id: string;
  notePath: string;
  front: string;
  back: string;
  created: string;
  fsrs: CardSchedule;
}

export interface QueuedCard extends StoredCard {
  /** When the card would next be due for each grade, for labelling the buttons. */
  intervals: { again: string; hard: string; good: string; easy: string };
}

export interface ReviewQueue {
  cards: QueuedCard[];
  /** due/new: cards available today; heldBack: due cards over today's limits. */
  counts: { due: number; new: number; total: number; heldBack: number };
}

export interface DailyLimits {
  dailyCardLimit: number;
  newCardsPerDay: number;
}

/** One graded review, appended to .steward/reviews.jsonl. */
export interface ReviewLogEntry {
  cardId: string;
  notePath: string;
  grade: Grade;
  /** FSRS state before the review: 0 new, 1 learning, 2 review, 3 relearning. */
  stateBefore: number;
  reviewedAt: string;
  /** Days until the card is due again after this review. */
  scheduledDays: number;
}

export interface ReviewStats {
  cards: { total: number; new: number; learning: number; review: number; relearning: number; mature: number };
  reviews: {
    today: number;
    total: number;
    /** Consecutive days with reviews, ending today (or yesterday if none yet today). */
    streak: number;
    /** Share of reviews of graduated (review-state) cards not graded Again, in the window; null if none. */
    retention: number | null;
    daily: { date: string; count: number; again: number }[];
  };
  /** Cards due per day for the next 14 days; today includes overdue cards. */
  forecast: { date: string; count: number }[];
}

/** Local calendar day as YYYY-MM-DD. */
const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const MATURE_DAYS = 21;

interface CardsFile {
  version: 1;
  cards: StoredCard[];
}

const FILE = join(".steward", "cards.json");
const LOG = join(".steward", "reviews.jsonl");

const toStored = (c: FsrsCard): CardSchedule => ({
  due: c.due.toISOString(),
  stability: c.stability,
  difficulty: c.difficulty,
  scheduled_days: c.scheduled_days,
  reps: c.reps,
  lapses: c.lapses,
  learning_steps: c.learning_steps,
  state: c.state,
  ...(c.last_review ? { last_review: c.last_review.toISOString() } : {}),
});

const toFsrs = (s: CardSchedule): FsrsCard =>
  ({
    ...s,
    due: new Date(s.due),
    last_review: s.last_review ? new Date(s.last_review) : undefined,
    elapsed_days: 0, // derived by ts-fsrs from last_review; kept for older type versions
  }) as FsrsCard;

function checkNotePath(p: string): void {
  const parts = p.split("/");
  if (!p.endsWith(".md") || p.startsWith("/") || parts.some((s) => s === ".." || s === "" || s.startsWith("."))) {
    throw new VaultError(`Invalid note path: ${p}`);
  }
}

/** Flashcards and their FSRS review state, stored as one JSON file inside the vault. */
export class CardStore {
  private data: CardsFile | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private scheduler: FSRS;
  private now: () => Date;

  constructor(private root: string, opts: { now?: () => Date; fuzz?: boolean } = {}) {
    this.now = opts.now ?? (() => new Date());
    this.scheduler = fsrs(generatorParameters({ enable_fuzz: opts.fuzz ?? true }));
  }

  private async load(): Promise<CardsFile> {
    if (this.data) return this.data;
    try {
      this.data = JSON.parse(await readFile(join(this.root, FILE), "utf8")) as CardsFile;
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      this.data = { version: 1, cards: [] };
    }
    return this.data;
  }

  private async save(): Promise<void> {
    const path = join(this.root, FILE);
    await mkdir(join(this.root, ".steward"), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(this.data, null, 2) + "\n", "utf8");
    await rename(`${path}.tmp`, path);
  }

  /** Run mutations one at a time so concurrent requests never clobber each other's writes. */
  private mutate<T>(fn: (data: CardsFile) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const result = fn(await this.load());
      await this.save();
      return result;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private find(data: CardsFile, id: string): StoredCard {
    const card = data.cards.find((c) => c.id === id);
    if (!card) throw new VaultError(`Card not found: ${id}`, 404);
    return card;
  }

  async list(notePath?: string): Promise<StoredCard[]> {
    const { cards } = await this.load();
    return notePath ? cards.filter((c) => c.notePath === notePath) : [...cards];
  }

  async add(notePath: string, drafts: { front: string; back: string }[]): Promise<StoredCard[]> {
    checkNotePath(notePath);
    const now = this.now();
    const fresh = drafts
      .map((d) => ({ front: String(d.front ?? "").trim(), back: String(d.back ?? "").trim() }))
      .filter((d) => d.front && d.back)
      .map(
        (d): StoredCard => ({
          id: randomUUID(),
          notePath,
          ...d,
          created: now.toISOString(),
          fsrs: toStored(createEmptyCard(now)),
        }),
      );
    return this.mutate((data) => {
      data.cards.push(...fresh);
      return fresh;
    });
  }

  /** Re-point cards of notes under `from` (a folder) to `to` after it was moved; returns how many. */
  moveNotes(from: string, to: string): Promise<number> {
    return this.mutate((data) => {
      let moved = 0;
      for (const c of data.cards) {
        if (c.notePath.startsWith(`${from}/`)) {
          c.notePath = to + c.notePath.slice(from.length);
          moved++;
        }
      }
      return moved;
    });
  }

  /** Re-point the cards of one renamed or moved note; returns how many. */
  moveNote(from: string, to: string): Promise<number> {
    return this.mutate((data) => {
      const cards = data.cards.filter((c) => c.notePath === from);
      cards.forEach((c) => (c.notePath = to));
      return cards.length;
    });
  }

  remove(id: string): Promise<void> {
    return this.mutate((data) => {
      const card = this.find(data, id);
      data.cards.splice(data.cards.indexOf(card), 1);
    });
  }

  async review(id: string, grade: Grade): Promise<StoredCard> {
    if (![Grade.Again, Grade.Hard, Grade.Good, Grade.Easy].includes(grade)) {
      throw new VaultError(`Invalid grade: ${grade}`, 400);
    }
    const now = this.now();
    let entry: ReviewLogEntry | undefined;
    const reviewed = await this.mutate((data) => {
      const card = this.find(data, id);
      const stateBefore = card.fsrs.state;
      card.fsrs = toStored(this.scheduler.next(toFsrs(card.fsrs), now, grade as FsrsGrade).card);
      entry = {
        cardId: card.id,
        notePath: card.notePath,
        grade,
        stateBefore,
        reviewedAt: now.toISOString(),
        scheduledDays: card.fsrs.scheduled_days,
      };
      return card;
    });
    await appendFile(join(this.root, LOG), JSON.stringify(entry) + "\n", "utf8");
    return reviewed;
  }

  /** Every category (folder) that has cards, with its queue counts; "" is the whole library. */
  async categoryCounts(limits?: DailyLimits): Promise<{ category: string; due: number; new: number; total: number }[]> {
    const categories = new Set([""]);
    for (const c of (await this.load()).cards) {
      const parts = c.notePath.split("/").slice(0, -1);
      parts.forEach((_, i) => categories.add(parts.slice(0, i + 1).join("/")));
    }
    const rows = [];
    for (const category of [...categories].sort((a, b) => a.localeCompare(b))) {
      const { counts } = await this.queue(0, limits, category);
      rows.push({ category, due: counts.due, new: counts.new, total: counts.total });
    }
    return rows;
  }

  async reviewLog(): Promise<ReviewLogEntry[]> {
    let text: string;
    try {
      text = await readFile(join(this.root, LOG), "utf8");
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    return text
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as ReviewLogEntry];
        } catch {
          return [];
        }
      });
  }

  /** Card, review-history and forecast statistics; `days` is the window for daily counts and retention. */
  async stats(days = 30): Promise<ReviewStats> {
    const now = this.now();
    const { cards } = await this.load();
    const log = await this.reviewLog();

    const byState = [0, 0, 0, 0];
    for (const c of cards) byState[c.fsrs.state] = (byState[c.fsrs.state] ?? 0) + 1;

    const perDay = new Map<string, { count: number; again: number }>();
    for (const r of log) {
      const k = dayKey(new Date(r.reviewedAt));
      const d = perDay.get(k) ?? { count: 0, again: 0 };
      d.count++;
      if (r.grade === Grade.Again) d.again++;
      perDay.set(k, d);
    }

    const today = dayKey(now);
    let streak = 0;
    for (let i = perDay.has(today) ? 0 : 1; perDay.has(dayKey(addDays(now, -i))); i++) streak++;

    const windowStart = addDays(now, -(days - 1));
    const graduated = log.filter((r) => r.stateBefore === State.Review && new Date(r.reviewedAt) >= windowStart);
    const retention = graduated.length ? graduated.filter((r) => r.grade !== Grade.Again).length / graduated.length : null;

    const forecast = Array.from({ length: 14 }, (_, i) => ({ date: dayKey(addDays(now, i)), count: 0 }));
    const endOfToday = addDays(now, 1);
    for (const c of cards) {
      const due = new Date(c.fsrs.due);
      const slot = due < endOfToday ? forecast[0] : forecast.find((f) => f.date === dayKey(due));
      if (slot) slot.count++;
    }

    return {
      cards: {
        total: cards.length,
        new: byState[State.New],
        learning: byState[State.Learning],
        review: byState[State.Review],
        relearning: byState[State.Relearning],
        mature: cards.filter((c) => c.fsrs.state === State.Review && c.fsrs.stability >= MATURE_DAYS).length,
      },
      reviews: {
        today: perDay.get(today)?.count ?? 0,
        total: log.length,
        streak,
        retention,
        daily: Array.from({ length: days }, (_, i) => {
          const date = dayKey(addDays(now, i - (days - 1)));
          return { date, ...(perDay.get(date) ?? { count: 0, again: 0 }) };
        }),
      },
      forecast,
    };
  }

  /**
   * Cards due now, in due order, within the daily limits: a card already studied today never counts
   * again (so "Again" steps keep coming back), and new cards are capped separately. With a category,
   * only cards from notes in that folder (and below) are included; the daily limits stay global.
   */
  async queue(limit = 100, limits?: DailyLimits, category = ""): Promise<ReviewQueue> {
    const now = this.now();
    const cards = (await this.load()).cards.filter((c) => !category || c.notePath.startsWith(`${category}/`));
    const due = cards
      .filter((c) => new Date(c.fsrs.due) <= now)
      .sort((a, b) => a.fsrs.due.localeCompare(b.fsrs.due));

    let available = due;
    if (limits) {
      const today = dayKey(now);
      const todays = (await this.reviewLog()).filter((r) => dayKey(new Date(r.reviewedAt)) === today);
      const studied = new Set(todays.map((r) => r.cardId));
      const startedNew = new Set(todays.filter((r) => r.stateBefore === State.New).map((r) => r.cardId));
      let remaining = Math.max(0, limits.dailyCardLimit - studied.size);
      let newRemaining = Math.max(0, limits.newCardsPerDay - startedNew.size);
      available = due.filter((c) => {
        if (studied.has(c.id)) return true;
        if (remaining === 0) return false;
        if (c.fsrs.state === State.New) {
          if (newRemaining === 0) return false;
          newRemaining--;
        }
        remaining--;
        return true;
      });
    }

    return {
      counts: {
        due: available.length,
        new: available.filter((c) => c.fsrs.state === State.New).length,
        total: cards.length,
        heldBack: due.length - available.length,
      },
      cards: available.slice(0, limit).map((c) => {
        const outcomes = this.scheduler.repeat(toFsrs(c.fsrs), now);
        const at = (g: Grade) => outcomes[g as FsrsGrade].card.due.toISOString();
        return { ...c, intervals: { again: at(Grade.Again), hard: at(Grade.Hard), good: at(Grade.Good), easy: at(Grade.Easy) } };
      }),
    };
  }
}
