import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCategoryOrder, DEFAULT_SETTINGS, SettingsStore } from "../server/settings.ts";
import type { TreeNode } from "../server/vault.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-settings-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("SettingsStore", () => {
  it("returns defaults when nothing is saved", async () => {
    expect(await new SettingsStore(root).get()).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({ dailyCardLimit: 100, newCardsPerDay: 20, categoryOrder: {}, aiProvider: "claude", aiModel: "", reminderHour: -1 });
  });

  it("saves partial updates to .steward/settings.json and reloads them", async () => {
    const saved = await new SettingsStore(root).update({ dailyCardLimit: 30 });
    expect(saved).toEqual({ dailyCardLimit: 30, newCardsPerDay: 20, categoryOrder: {}, aiProvider: "claude", aiModel: "", reminderHour: -1 });
    expect(JSON.parse(await readFile(join(root, ".steward", "settings.json"), "utf8"))).toEqual(saved);
    expect(await new SettingsStore(root).get()).toEqual(saved);
  });

  it("rejects values that are not whole numbers from 0 to 9999", async () => {
    const s = new SettingsStore(root);
    for (const bad of [-1, 1.5, 10000, "10", null]) {
      await expect(s.update({ dailyCardLimit: bad as never })).rejects.toMatchObject({ status: 400 });
    }
    await expect(s.update({ unknown: 1 } as never)).rejects.toMatchObject({ status: 400 });
  });
});

describe("category order", () => {
  it("defaults to no custom order and saves an order per parent folder", async () => {
    const s = new SettingsStore(root);
    expect((await s.get()).categoryOrder).toEqual({});
    await s.setCategoryOrder("", ["mlir", "app"]);
    await s.setCategoryOrder("mlir", ["passes"]);
    expect((await s.get()).categoryOrder).toEqual({ "": ["mlir", "app"], mlir: ["passes"] });
  });

  it("follows renames and moves, and forgets deleted categories", async () => {
    const s = new SettingsStore(root);
    await s.setCategoryOrder("", ["mlir", "app"]);
    await s.setCategoryOrder("mlir", ["passes", "dialects"]);
    await s.moveCategory("mlir", "compiler");
    expect((await s.get()).categoryOrder).toEqual({ "": ["compiler", "app"], compiler: ["passes", "dialects"] });
    await s.moveCategory("compiler/passes", "passes");
    expect((await s.get()).categoryOrder).toEqual({ "": ["compiler", "app"], compiler: ["dialects"] });
    await s.removeCategory("app");
    expect((await s.get()).categoryOrder[""]).toEqual(["compiler"]);
  });

  it("rejects invalid orders", async () => {
    const s = new SettingsStore(root);
    await expect(s.setCategoryOrder("", ["a", "a"])).rejects.toMatchObject({ status: 400 });
    await expect(s.setCategoryOrder("", ["a/b"])).rejects.toMatchObject({ status: 400 });
    await expect(s.update({ categoryOrder: {} } as never)).rejects.toMatchObject({ status: 400 });
  });
});

describe("applyCategoryOrder", () => {
  const folder = (path: string, children: TreeNode[] = []): TreeNode => ({ name: path.split("/").pop()!, path, type: "folder", children });
  const note = (path: string): TreeNode => ({ name: path, path, type: "note" });

  it("puts ordered folders first, then the rest alphabetically, notes last; applies to nested levels", () => {
    const tree = folder("", [folder("app"), folder("interview"), folder("mlir", [folder("mlir/a"), folder("mlir/b")]), note("Inbox.md")]);
    const ordered = applyCategoryOrder(tree, { "": ["mlir", "gone", "app"], mlir: ["b"] });
    expect(ordered.children!.map((c) => c.name)).toEqual(["mlir", "app", "interview", "Inbox.md"]);
    expect(ordered.children![0].children!.map((c) => c.name)).toEqual(["b", "a"]);
  });
});

describe("assistant settings", () => {
  it("defaults to the Claude provider with its default model and saves choices", async () => {
    const s = new SettingsStore(root);
    expect(await s.get()).toMatchObject({ aiProvider: "claude", aiModel: "", reminderHour: -1 });
    expect(await s.update({ aiModel: "sonnet" })).toMatchObject({ aiProvider: "claude", aiModel: "sonnet" });
  });

  it("rejects malformed provider and model ids", async () => {
    const s = new SettingsStore(root);
    await expect(s.update({ aiModel: "bad model!" } as never)).rejects.toMatchObject({ status: 400 });
    await expect(s.update({ aiProvider: 3 } as never)).rejects.toMatchObject({ status: 400 });
  });
});

describe("reminderHour", () => {
  it("accepts -1 (off) or an hour of the day", async () => {
    const store = new SettingsStore(root);
    expect((await store.update({ reminderHour: 8 })).reminderHour).toBe(8);
    expect((await store.update({ reminderHour: -1 })).reminderHour).toBe(-1);
    await expect(store.update({ reminderHour: 24 })).rejects.toMatchObject({ status: 400 });
    await expect(store.update({ reminderHour: 7.5 })).rejects.toMatchObject({ status: 400 });
  });
});
