import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isVaultChange, VaultWatcher } from "../server/watcher.ts";

describe("isVaultChange", () => {
  it("accepts notes and folders", () => {
    expect(isVaultChange("mlir/Dialects.md")).toBe(true);
    expect(isVaultChange("Inbox.md")).toBe(true);
    expect(isVaultChange("rust")).toBe(true);
    expect(isVaultChange("rust/async")).toBe(true);
  });

  it("ignores hidden paths and non-markdown files", () => {
    expect(isVaultChange(".obsidian/workspace.json")).toBe(false);
    expect(isVaultChange(".git/index")).toBe(false);
    expect(isVaultChange("mlir/.DS_Store")).toBe(false);
    expect(isVaultChange("img/pic.png")).toBe(false);
    expect(isVaultChange("")).toBe(false);
  });
});

describe("VaultWatcher", () => {
  let root: string;
  let watcher: VaultWatcher;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "ks-watch-")));
    await mkdir(join(root, "mlir"));
    await mkdir(join(root, ".obsidian"));
    watcher = new VaultWatcher(root, 100);
    watcher.start();
    await new Promise((r) => setTimeout(r, 100));
  });

  afterEach(async () => {
    watcher.close();
    await rm(root, { recursive: true, force: true });
  });

  /** Accumulate reported paths across batches until `want` are all seen (FSEvents may split or delay batches). */
  const collectUntil = (w: VaultWatcher, want: string[]) =>
    new Promise<Set<string>>((resolve, reject) => {
      const seen = new Set<string>();
      const timer = setTimeout(() => (off(), reject(new Error(`saw only ${[...seen]}`))), 3000);
      const off = w.subscribe((paths) => {
        paths.forEach((p) => seen.add(p));
        if (want.every((p) => seen.has(p))) {
          clearTimeout(timer);
          off();
          resolve(seen);
        }
      });
    });

  it("reports changed vault-relative paths, excluding hidden folders", async () => {
    const changed = collectUntil(watcher, ["mlir/A.md", "B.md"]);
    await writeFile(join(root, ".obsidian", "workspace.json"), "{}");
    await writeFile(join(root, "mlir", "A.md"), "a");
    await writeFile(join(root, "B.md"), "b");
    const seen = await changed;
    expect([...seen].some((p) => p.startsWith(".obsidian"))).toBe(false);
  });

  it("debounces a burst of writes into one batch", async () => {
    await new Promise((r) => setTimeout(r, 300)); // let setup events drain
    const batches: string[][] = [];
    const off = watcher.subscribe((paths) => batches.push(paths));
    for (let i = 0; i < 5; i++) await writeFile(join(root, "Burst.md"), String(i));
    await new Promise((r) => setTimeout(r, 400));
    off();
    expect(batches.filter((b) => b.includes("Burst.md"))).toHaveLength(1);
  });

  it("stops notifying after unsubscribe", async () => {
    let calls = 0;
    const off = watcher.subscribe(() => calls++);
    off();
    await writeFile(join(root, "C.md"), "c");
    await new Promise((r) => setTimeout(r, 300));
    expect(calls).toBe(0);
  });
});
