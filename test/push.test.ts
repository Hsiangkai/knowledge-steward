import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PushStore, remindIfDue, shouldRemind, type Sender } from "../server/push.ts";

const at = (h: number, m = 0) => new Date(2026, 11, 10, h, m);
const SUB = { endpoint: "https://push.example.com/abc", keys: { p256dh: "BPk", auth: "au" } };
const SUB2 = { endpoint: "https://push.example.com/def", keys: { p256dh: "BPk2", auth: "au2" } };

describe("shouldRemind", () => {
  it("sends once per day, at or after the chosen hour, only when cards are due", () => {
    expect(shouldRemind(at(8), 8, undefined, 3)).toBe(true);
    expect(shouldRemind(at(15), 8, undefined, 3)).toBe(true); // server was down at 8
    expect(shouldRemind(at(7, 59), 8, undefined, 3)).toBe(false);
    expect(shouldRemind(at(9), 8, "2026-12-10", 3)).toBe(false);
    expect(shouldRemind(at(9), 8, "2026-12-09", 3)).toBe(true);
    expect(shouldRemind(at(9), 8, undefined, 0)).toBe(false);
    expect(shouldRemind(at(9), -1, undefined, 3)).toBe(false); // off
  });
});

let dir: string;
let sent: { endpoint: string; payload: string }[];
let gone: Set<string>;
const sender: Sender = async (sub, payload) => {
  if (gone.has(sub.endpoint)) throw Object.assign(new Error("gone"), { statusCode: 410 });
  sent.push({ endpoint: sub.endpoint, payload });
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ks-push-"));
  sent = [];
  gone = new Set();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("PushStore", () => {
  it("creates VAPID keys once, readable only by the owner", async () => {
    const store = new PushStore(dir, { subject: "mailto:a@example.com", sender });
    const key = await store.publicKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(await new PushStore(dir, { subject: "mailto:a@example.com", sender }).publicKey()).toBe(key);
    expect((await stat(join(dir, "vapid.json"))).mode & 0o777).toBe(0o600);
  });

  it("adds devices once, removes them, and validates subscriptions", async () => {
    const store = new PushStore(dir, { subject: "mailto:a@example.com", sender });
    expect(await store.subscribe(SUB)).toBe(1);
    expect(await store.subscribe({ ...SUB, keys: { p256dh: "new", auth: "new" } })).toBe(1);
    expect(await store.subscribe(SUB2)).toBe(2);
    expect(await store.unsubscribe(SUB.endpoint)).toBe(1);
    expect(JSON.parse(await readFile(join(dir, "subscriptions.json"), "utf8"))).toEqual([SUB2]);
    await expect(store.subscribe({ endpoint: "http://insecure", keys: { p256dh: "a", auth: "b" } })).rejects.toMatchObject({ status: 400 });
    await expect(store.subscribe({ endpoint: "https://x" } as never)).rejects.toMatchObject({ status: 400 });
  });

  it("sends to every device and forgets expired ones", async () => {
    const store = new PushStore(dir, { subject: "mailto:a@example.com", sender });
    await store.subscribe(SUB);
    await store.subscribe(SUB2);
    gone.add(SUB.endpoint);
    expect(await store.send({ title: "T", body: "B", url: "/" })).toEqual({ sent: 1, removed: 1 });
    expect(JSON.parse(sent[0].payload)).toEqual({ title: "T", body: "B", url: "/" });
    expect(await store.devices()).toBe(1);
  });
});

describe("remindIfDue", () => {
  it("sends one reminder a day with the due count, linking to the review", async () => {
    const store = new PushStore(dir, { subject: "mailto:a@example.com", sender });
    await store.subscribe(SUB);
    const deps = { push: store, reminderHour: async () => 8, dueCount: async () => 5, appUrl: "/kb/" };
    expect(await remindIfDue(deps, at(9))).toBe(true);
    expect(JSON.parse(sent[0].payload)).toEqual({ title: "Time to review", body: "5 cards are due today.", url: "/kb/?review=1" });
    expect(await remindIfDue(deps, at(10))).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("skips when there are no devices", async () => {
    const store = new PushStore(dir, { subject: "mailto:a@example.com", sender });
    expect(await remindIfDue({ push: store, reminderHour: async () => 8, dueCount: async () => 5, appUrl: "/" }, at(9))).toBe(false);
  });
});
