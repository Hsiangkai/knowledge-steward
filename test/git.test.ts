import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { autoCommit, commitMessage, withAutoCommit } from "../server/git.ts";
import type { AssistantEvent, AssistantRunner } from "../server/assistant.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-git-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  await writeFile(join(root, "existing.md"), "v1");
  git("add", "-A");
  git("commit", "-qm", "init");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("commitMessage", () => {
  it("summarizes mode, prompt and files", () => {
    const msg = commitMessage({ mode: "create", prompt: "Rust async runtimes\nmore" }, ["rust/Async.md"]);
    expect(msg.split("\n")[0]).toBe("Claude create: Rust async runtimes");
    expect(msg).toContain("- rust/Async.md");
  });

  it("names the provider that made the change", () => {
    expect(commitMessage({ mode: "ask", prompt: "hi" }, ["a.md"], "Grok").split("\n")[0]).toBe("Grok ask: hi");
  });

  it("truncates long subjects and falls back to the note path for expand", () => {
    expect(commitMessage({ mode: "ask", prompt: "x".repeat(100) }, ["a.md"]).split("\n")[0].length).toBeLessThanOrEqual(72);
    expect(commitMessage({ mode: "expand", prompt: "", notePath: "mlir/D.md" }, ["mlir/D.md"]).split("\n")[0]).toBe(
      "Claude expand: mlir/D.md",
    );
  });
});

describe("autoCommit", () => {
  it("commits only the given files, leaving other changes uncommitted", async () => {
    await mkdir(join(root, "rust"));
    await writeFile(join(root, "rust", "Async.md"), "new");
    await writeFile(join(root, "existing.md"), "v2");
    await writeFile(join(root, "unrelated.md"), "mine");

    const hash = await autoCommit(root, ["rust/Async.md", "existing.md"], "Claude create: x");
    expect(hash).toMatch(/^[0-9a-f]{7,}$/);
    expect(git("log", "-1", "--format=%s")).toBe("Claude create: x");
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["existing.md", "rust/Async.md"]);
    expect(git("status", "--porcelain")).toBe("?? unrelated.md");
  });

  it("does not sweep in files the user already staged", async () => {
    await writeFile(join(root, "staged.md"), "staged");
    git("add", "staged.md");
    await writeFile(join(root, "existing.md"), "v2");
    await autoCommit(root, ["existing.md"], "Claude expand: existing.md");
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("existing.md");
    expect(git("status", "--porcelain")).toBe("A  staged.md");
  });

  it("returns null when files are unchanged", async () => {
    expect(await autoCommit(root, ["existing.md"], "msg")).toBeNull();
  });

  it("returns null when the vault is not a git repo", async () => {
    const plain = await mkdtemp(join(tmpdir(), "ks-plain-"));
    await writeFile(join(plain, "a.md"), "a");
    expect(await autoCommit(plain, ["a.md"], "msg")).toBeNull();
    await rm(plain, { recursive: true, force: true });
  });

  it("ignores paths outside the vault or in dot-folders", async () => {
    await mkdir(join(root, ".obsidian"));
    await writeFile(join(root, ".obsidian", "x.md"), "x");
    expect(await autoCommit(root, ["../evil.md", ".obsidian/x.md", "/etc/passwd"], "msg")).toBeNull();
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });
});

describe("withAutoCommit", () => {
  it("commits after the run and emits a commit event before done", async () => {
    const inner: AssistantRunner = async (_req, emit) => {
      await writeFile(join(root, "existing.md"), "by claude");
      emit({ type: "text", text: "ok" });
      emit({ type: "done", sessionId: "s", isError: false, changedFiles: ["existing.md"] });
    };
    const events: AssistantEvent[] = [];
    await withAutoCommit(inner, root, "Grok")({ mode: "expand", prompt: "", notePath: "existing.md" }, (e) => events.push(e), new AbortController().signal);

    expect(events.map((e) => e.type)).toEqual(["text", "commit", "done"]);
    const commit = events[1] as Extract<AssistantEvent, { type: "commit" }>;
    expect(git("rev-parse", "--short", "HEAD")).toBe(commit.hash);
    expect(commit.message).toBe("Grok expand: existing.md");
  });

  it("passes done through untouched when nothing changed", async () => {
    const inner: AssistantRunner = async (_req, emit) => {
      emit({ type: "done", isError: false, changedFiles: [] });
    };
    const events: AssistantEvent[] = [];
    await withAutoCommit(inner, root)({ mode: "ask", prompt: "q" }, (e) => events.push(e), new AbortController().signal);
    expect(events).toEqual([{ type: "done", isError: false, changedFiles: [] }]);
  });

  it("emits an error event but still completes when the commit fails", async () => {
    const inner: AssistantRunner = async (_req, emit) => {
      await writeFile(join(root, "existing.md"), "changed");
      emit({ type: "done", isError: false, changedFiles: ["existing.md"] });
    };
    git("config", "core.hooksPath", join(root, "hooks"));
    await mkdir(join(root, "hooks"));
    await writeFile(join(root, "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const events: AssistantEvent[] = [];
    await withAutoCommit(inner, root)({ mode: "ask", prompt: "q" }, (e) => events.push(e), new AbortController().signal);
    expect(events.map((e) => e.type)).toEqual(["error", "done"]);
  });
});

describe("autoCommit with renamed folders", () => {
  it("commits a folder rename given the old and new paths, tracked or not", async () => {
    const { rename } = await import("node:fs/promises");
    await mkdir(join(root, "a"));
    await writeFile(join(root, "a", "x.md"), "x");
    git("add", "-A");
    git("commit", "-qm", "add a");
    await rename(join(root, "a"), join(root, "b"));
    const hash = await autoCommit(root, ["a", "b"], "Move category a -> b");
    expect(hash).toBeTruthy();
    expect(git("show", "--name-status", "--format=", "HEAD")).toMatch(/R100\s+a\/x\.md\s+b\/x\.md/);

    await mkdir(join(root, "c"));
    await writeFile(join(root, "c", "y.md"), "y"); // never committed
    await rename(join(root, "c"), join(root, "d"));
    expect(await autoCommit(root, ["c", "d"], "Move category c -> d")).toBeTruthy();
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("d/y.md");
  });
});

describe("concurrent autoCommit", () => {
  it("serializes commits to the same vault so none is lost", async () => {
    await Promise.all(["x", "y", "z"].map((n) => writeFile(join(root, `${n}.md`), n)));
    const hashes = await Promise.all(["x", "y", "z"].map((n) => autoCommit(root, [`${n}.md`], `Add ${n}`)));
    expect(hashes.every(Boolean)).toBe(true);
    expect(git("log", "--format=%s", "-3").split("\n").sort()).toEqual(["Add x", "Add y", "Add z"]);
  });
});
