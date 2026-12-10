import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CardStore, Grade } from "../server/cards.ts";
import { VaultError } from "../server/vault.ts";

let root: string;
let now: Date;
let store: CardStore;

const minutes = (m: number) => new Date(now.getTime() + m * 60_000);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-cards-"));
  now = new Date("2026-12-09T10:00:00Z");
  store = new CardStore(root, { now: () => now, fuzz: false });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("CardStore", () => {
  it("adds cards for a note as new, immediately due, and persists them in .steward/cards.json", async () => {
    const added = await store.add("mlir/Regions.md", [
      { front: "What does a region contain?", back: "Blocks." },
      { front: "  ", back: "dropped: empty front" },
    ]);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ notePath: "mlir/Regions.md", front: "What does a region contain?", back: "Blocks." });
    expect(added[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(added[0].fsrs.state).toBe(0);
    expect(added[0].fsrs.due).toBe(now.toISOString());

    const file = JSON.parse(await readFile(join(root, ".steward", "cards.json"), "utf8"));
    expect(file.version).toBe(1);
    expect(file.cards).toHaveLength(1);

    const reopened = new CardStore(root, { now: () => now, fuzz: false });
    expect(await reopened.list("mlir/Regions.md")).toHaveLength(1);
  });

  it("lists cards per note or all", async () => {
    await store.add("a.md", [{ front: "q1", back: "a1" }]);
    await store.add("b.md", [{ front: "q2", back: "a2" }]);
    expect((await store.list("a.md")).map((c) => c.front)).toEqual(["q1"]);
    expect(await store.list()).toHaveLength(2);
  });

  it("rejects invalid note paths", async () => {
    await expect(store.add("../x.md", [{ front: "q", back: "a" }])).rejects.toThrow(VaultError);
    await expect(store.add("x.txt", [{ front: "q", back: "a" }])).rejects.toThrow(VaultError);
  });

  it("schedules reviews with FSRS and records the review", async () => {
    const [card] = await store.add("a.md", [{ front: "q", back: "a" }]);
    const good = await store.review(card.id, Grade.Good);
    expect(good.fsrs.reps).toBe(1);
    expect(good.fsrs.last_review).toBe(now.toISOString());
    expect(new Date(good.fsrs.due).getTime()).toBeGreaterThan(now.getTime());

    const [easyCard] = await store.add("a.md", [{ front: "q2", back: "a2" }]);
    const easy = await store.review(easyCard.id, Grade.Easy);
    expect(new Date(easy.fsrs.due).getTime()).toBeGreaterThan(new Date(good.fsrs.due).getTime());
  });

  it("builds a due queue with counts and the next due time for each grade", async () => {
    const [a, b] = await store.add("a.md", [
      { front: "q1", back: "a1" },
      { front: "q2", back: "a2" },
    ]);
    await store.review(a.id, Grade.Easy); // no longer due today

    const q = await store.queue();
    expect(q.counts).toEqual({ due: 1, new: 1, total: 2, heldBack: 0 });
    expect(q.cards.map((c) => c.id)).toEqual([b.id]);
    const iv = q.cards[0].intervals;
    expect(Object.keys(iv)).toEqual(["again", "hard", "good", "easy"]);
    expect(new Date(iv.again).getTime()).toBeLessThan(new Date(iv.easy).getTime());

    now = minutes(60 * 24 * 365);
    expect((await store.queue()).counts.due).toBe(2);
  });

  it("orders the queue by due time and honours the limit", async () => {
    const cards = await store.add("a.md", [
      { front: "q1", back: "a1" },
      { front: "q2", back: "a2" },
      { front: "q3", back: "a3" },
    ]);
    await store.review(cards[0].id, Grade.Again); // due again a minute later than the untouched cards
    now = minutes(30);
    const q = await store.queue(2);
    expect(q.counts.due).toBe(3);
    expect(q.cards.map((c) => c.id)).toEqual([cards[1].id, cards[2].id]);
  });

  it("deletes cards and 404s for unknown ids", async () => {
    const [card] = await store.add("a.md", [{ front: "q", back: "a" }]);
    await store.remove(card.id);
    expect(await store.list()).toEqual([]);
    await expect(store.remove(card.id)).rejects.toMatchObject({ status: 404 });
    await expect(store.review("nope", Grade.Good)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects invalid grades", async () => {
    const [card] = await store.add("a.md", [{ front: "q", back: "a" }]);
    await expect(store.review(card.id, 5 as Grade)).rejects.toMatchObject({ status: 400 });
  });

  it("serializes concurrent writes without losing cards", async () => {
    await Promise.all([store.add("a.md", [{ front: "q1", back: "a" }]), store.add("b.md", [{ front: "q2", back: "a" }])]);
    const reopened = new CardStore(root, { now: () => now, fuzz: false });
    expect(await reopened.list()).toHaveLength(2);
  });
});

describe("review log and statistics", () => {
  // Local-time dates so day buckets don't depend on the machine's time zone.
  const at = (day: number, hour = 12) => new Date(2026, 11, day, hour);

  it("appends one log entry per review to .steward/reviews.jsonl", async () => {
    now = at(9);
    const [card] = await store.add("a.md", [{ front: "q", back: "a" }]);
    await store.review(card.id, Grade.Good);
    const lines = (await readFile(join(root, ".steward", "reviews.jsonl"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ cardId: card.id, notePath: "a.md", grade: 3, stateBefore: 0, reviewedAt: now.toISOString() });
  });

  it("summarizes cards, daily reviews, streak, retention and the due forecast", async () => {
    now = at(7);
    const [a, b, c] = await store.add("a.md", [
      { front: "q1", back: "a1" },
      { front: "q2", back: "a2" },
      { front: "q3", back: "a3" },
    ]);
    await store.review(a.id, Grade.Easy);
    now = at(8);
    await store.review(b.id, Grade.Good);
    now = at(9);
    await store.review(c.id, Grade.Again);

    const s = await store.stats(7);
    expect(s.cards).toMatchObject({ total: 3, new: 0 });
    expect(s.cards.learning + s.cards.review + s.cards.relearning).toBe(3);
    expect(s.reviews.today).toBe(1);
    expect(s.reviews.total).toBe(3);
    expect(s.reviews.streak).toBe(3);
    expect(s.reviews.daily).toHaveLength(7);
    expect(s.reviews.daily.at(-1)).toEqual({ date: "2026-12-09", count: 1, again: 1 });
    expect(s.reviews.daily.at(-2)).toEqual({ date: "2026-12-08", count: 1, again: 0 });
    expect(s.reviews.daily[0].date).toBe("2026-12-03");
    // no review-state cards were graded yet, so retention is unknown
    expect(s.reviews.retention).toBeNull();
    expect(s.forecast).toHaveLength(14);
    expect(s.forecast[0].date).toBe("2026-12-09");
    expect(s.forecast.reduce((n, d) => n + d.count, 0)).toBeLessThanOrEqual(3);
  });

  it("breaks the streak after a day without reviews and computes retention on review cards", async () => {
    now = at(1);
    const [card] = await store.add("a.md", [{ front: "q", back: "a" }]);
    await store.review(card.id, Grade.Easy); // graduates to review state
    now = new Date((await store.list())[0].fsrs.due);
    await store.review(card.id, Grade.Good); // a successful review of a review-state card
    now = new Date(now.getTime() + 3 * 24 * 3600_000);
    const s = await store.stats(30);
    expect(s.reviews.streak).toBe(0);
    expect(s.reviews.retention).toBe(1);
  });
});

describe("daily limits", () => {
  const drafts = (n: number) => Array.from({ length: n }, (_, i) => ({ front: `q${i}`, back: `a${i}` }));

  it("introduces at most newCardsPerDay new cards and reports the rest as held back", async () => {
    await store.add("a.md", drafts(5));
    const q = await store.queue(100, { dailyCardLimit: 100, newCardsPerDay: 2 });
    expect(q.cards).toHaveLength(2);
    expect(q.counts).toMatchObject({ due: 2, new: 2, total: 5, heldBack: 3 });
  });

  it("counts new cards already started today against the new-card limit", async () => {
    const cards = await store.add("a.md", drafts(4));
    await store.review(cards[0].id, Grade.Easy);
    const q = await store.queue(100, { dailyCardLimit: 100, newCardsPerDay: 2 });
    expect(q.counts.new).toBe(1);
  });

  it("stops at the daily card limit but keeps cards already studied today", async () => {
    const cards = await store.add("a.md", drafts(5));
    await store.review(cards[0].id, Grade.Again); // studied today, due again in a minute
    await store.review(cards[1].id, Grade.Easy);
    now = minutes(5);
    const q = await store.queue(100, { dailyCardLimit: 2, newCardsPerDay: 100 });
    expect(q.cards.map((c) => c.id)).toEqual([cards[0].id]);
    expect(q.counts).toMatchObject({ due: 1, heldBack: 3 });
  });

  it("is unlimited without limits", async () => {
    await store.add("a.md", drafts(3));
    expect((await store.queue()).counts).toMatchObject({ due: 3, heldBack: 0 });
  });
});

describe("moveNotes", () => {
  it("re-points cards of notes inside a moved folder", async () => {
    await store.add("mlir/a.md", [{ front: "q", back: "a" }]);
    await store.add("mlir/passes/b.md", [{ front: "q", back: "a" }]);
    await store.add("mlirx/c.md", [{ front: "q", back: "a" }]);
    expect(await store.moveNotes("mlir", "compiler")).toBe(2);
    expect((await store.list()).map((c) => c.notePath).sort()).toEqual(["compiler/a.md", "compiler/passes/b.md", "mlirx/c.md"]);
  });
});

describe("review by category", () => {
  const limits = { dailyCardLimit: 100, newCardsPerDay: 100 };

  beforeEach(async () => {
    await store.add("mlir/a.md", [{ front: "m1", back: "a" }]);
    await store.add("mlir/passes/b.md", [{ front: "m2", back: "a" }]);
    await store.add("mlirx/c.md", [{ front: "x1", back: "a" }]);
    await store.add("Inbox.md", [{ front: "r1", back: "a" }]);
  });

  it("limits the queue to a category and its subcategories", async () => {
    const q = await store.queue(100, limits, "mlir");
    expect(q.cards.map((c) => c.front).sort()).toEqual(["m1", "m2"]);
    expect(q.counts).toMatchObject({ due: 2, total: 2 });
    expect((await store.queue(100, limits, "mlir/passes")).cards.map((c) => c.front)).toEqual(["m2"]);
    expect((await store.queue(100, limits, "")).counts.due).toBe(4);
  });

  it("shares the daily limit across categories", async () => {
    const all = await store.list();
    await store.review(all.find((c) => c.front === "x1")!.id, Grade.Easy);
    const q = await store.queue(100, { dailyCardLimit: 2, newCardsPerDay: 100 }, "mlir");
    expect(q.counts).toMatchObject({ due: 1, heldBack: 1 });
  });

  it("lists categories with cards and their counts", async () => {
    expect(await store.categoryCounts(limits)).toEqual([
      { category: "", due: 4, new: 4, total: 4 },
      { category: "mlir", due: 2, new: 2, total: 2 },
      { category: "mlir/passes", due: 1, new: 1, total: 1 },
      { category: "mlirx", due: 1, new: 1, total: 1 },
    ]);
  });
});

describe("moveNote (cards)", () => {
  it("re-points cards of one renamed note", async () => {
    await store.add("a/b.md", [{ front: "q", back: "a" }]);
    await store.add("a/bc.md", [{ front: "q", back: "a" }]);
    expect(await store.moveNote("a/b.md", "x/b2.md")).toBe(1);
    expect((await store.list()).map((c) => c.notePath).sort()).toEqual(["a/bc.md", "x/b2.md"]);
  });
});
