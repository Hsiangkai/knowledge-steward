import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatStore } from "../server/chats.ts";

let root: string;
let store: ChatStore;
const ID = "4f1c2b3a-0000-4000-8000-000000000001";
const ID2 = "4f1c2b3a-0000-4000-8000-000000000002";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-chats-"));
  store = new ChatStore(root, { now: () => new Date("2026-12-10T10:00:00Z") });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ChatStore", () => {
  it("saves a chat as .steward/chats/<id>.json and lists summaries newest first", async () => {
    await store.save(ID, { title: "Bread", provider: "claude", sessionId: "s1", turns: [{ role: "user", text: "hi" }] });
    store = new ChatStore(root, { now: () => new Date("2026-12-10T11:00:00Z") });
    await store.save(ID2, { title: "MLIR", provider: "claude", turns: [{ role: "user" }, { role: "claude" }] });

    expect(await readdir(join(root, ".steward", "chats"))).toEqual([`${ID}.json`, `${ID2}.json`].sort());
    expect(await store.list()).toEqual([
      { id: ID2, title: "MLIR", provider: "claude", turns: 2, createdAt: "2026-12-10T11:00:00.000Z", updatedAt: "2026-12-10T11:00:00.000Z" },
      { id: ID, title: "Bread", provider: "claude", turns: 1, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
    ]);
    expect(await store.get(ID)).toMatchObject({ id: ID, title: "Bread", sessionId: "s1", turns: [{ role: "user", text: "hi" }] });
  });

  it("keeps createdAt when a chat is updated", async () => {
    await store.save(ID, { title: "A", turns: [] });
    store = new ChatStore(root, { now: () => new Date("2026-12-11T10:00:00Z") });
    const updated = await store.save(ID, { title: "A2", turns: [{ role: "user" }] });
    expect(updated).toMatchObject({ createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-11T10:00:00.000Z", title: "A2" });
  });

  it("deletes chats and 404s for unknown ones", async () => {
    await store.save(ID, { title: "A", turns: [] });
    await store.remove(ID);
    expect(await store.list()).toEqual([]);
    await expect(store.get(ID)).rejects.toMatchObject({ status: 404 });
    await expect(store.remove(ID)).rejects.toMatchObject({ status: 404 });
  });

  it("validates ids, titles, turns and size", async () => {
    await expect(store.save("../evil", { title: "x", turns: [] })).rejects.toMatchObject({ status: 400 });
    await expect(store.save(ID, { title: "x", turns: "nope" as never })).rejects.toMatchObject({ status: 400 });
    await expect(store.save(ID, { title: "x".repeat(300), turns: [] })).rejects.toMatchObject({ status: 400 });
    const huge = [{ role: "user", text: "x".repeat(3 * 1024 * 1024) }];
    await expect(store.save(ID, { title: "x", turns: huge })).rejects.toMatchObject({ status: 413 });
  });
});
