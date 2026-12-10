import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { hasHistory, noteHistory, restoreVersion, undoCommit, versionAt } from "../server/history.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = (msg: string) => {
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-history-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("noteHistory", () => {
  it("lists versions newest first, following renames, and marks assistant runs", async () => {
    await writeFile(join(root, "a.md"), "v1\n");
    commit("Edit a.md");
    await writeFile(join(root, "a.md"), "v2\n");
    commit("Claude expand: a.md");
    await mkdir(join(root, "notes"));
    await rename(join(root, "a.md"), join(root, "notes/a2.md"));
    commit("Move category");

    const versions = await noteHistory(root, "notes/a2.md");
    expect(versions.map((v) => [v.subject, v.path, v.byAssistant])).toEqual([
      ["Move category", "notes/a2.md", false],
      ["Claude expand: a.md", "a.md", true],
      ["Edit a.md", "a.md", false],
    ]);
    expect(versions[0]).toMatchObject({ author: "Test" });
    expect(versions[0].short).toBe(versions[0].hash.slice(0, versions[0].short.length));
    expect(Date.parse(versions[0].date)).not.toBeNaN();
  });

  it("is empty for an untracked note, and hasHistory reports git availability", async () => {
    await writeFile(join(root, "new.md"), "x");
    expect(await noteHistory(root, "new.md")).toEqual([]);
    expect(await hasHistory(root)).toBe(true);
    const plain = await mkdtemp(join(tmpdir(), "ks-plain-"));
    expect(await hasHistory(plain)).toBe(false);
    await rm(plain, { recursive: true, force: true });
  });
});

describe("versionAt", () => {
  it("returns a version's content and the change it made", async () => {
    await writeFile(join(root, "a.md"), "line one\nold line\n");
    const first = commit("Edit a.md");
    await writeFile(join(root, "a.md"), "line one\nnew line\n");
    const second = commit("Claude expand: a.md");

    expect((await versionAt(root, "a.md", first)).content).toBe("line one\nold line\n");
    const { content, diff } = await versionAt(root, "a.md", second);
    expect(content).toBe("line one\nnew line\n");
    expect(diff).toContain("-old line");
    expect(diff).toContain("+new line");
  });

  it("rejects commits that aren't part of the note's history", async () => {
    await writeFile(join(root, "a.md"), "a");
    await writeFile(join(root, "b.md"), "b");
    commit("both");
    await writeFile(join(root, "b.md"), "b2");
    const other = commit("only b");
    await expect(versionAt(root, "a.md", other)).rejects.toMatchObject({ status: 404 });
  });
});

describe("restoreVersion", () => {
  it("writes an earlier version back and commits it", async () => {
    await writeFile(join(root, "a.md"), "good\n");
    const good = commit("Edit a.md");
    await writeFile(join(root, "a.md"), "bad\n");
    commit("Claude expand: a.md");

    const hash = await restoreVersion(root, "a.md", good);
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("good\n");
    expect(hash).toBeTruthy();
    expect(git("log", "-1", "--format=%s")).toBe(`Restore a.md to ${good.slice(0, 7)}`);
  });
});

describe("undoCommit", () => {
  it("restores changed files and removes files the run created", async () => {
    await writeFile(join(root, "b.md"), "before\n");
    commit("Edit b.md");
    await writeFile(join(root, "b.md"), "after\n");
    await writeFile(join(root, "c.md"), "created\n");
    const run = commit("Claude create: c");

    const r = await undoCommit(root, run);
    expect(r.files.sort()).toEqual(["b.md", "c.md"]);
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("before\n");
    expect(existsSync(join(root, "c.md"))).toBe(false);
    expect(git("log", "-1", "--format=%s")).toBe(`Undo ${run.slice(0, 7)}: Claude create: c`);
  });

  it("refuses when a file changed after the run, leaving everything untouched", async () => {
    await writeFile(join(root, "b.md"), "before\n");
    commit("Edit b.md");
    await writeFile(join(root, "b.md"), "after\n");
    const run = commit("Claude expand: b");
    await writeFile(join(root, "b.md"), "my later edit\n");

    await expect(undoCommit(root, run)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("my later edit\n");
  });

  it("restores binary files byte for byte", async () => {
    const before = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
    await writeFile(join(root, "img.png"), before);
    commit("Add image");
    await writeFile(join(root, "img.png"), Buffer.from([0x00, 0x01]));
    const run = commit("Claude expand: img");
    await undoCommit(root, run);
    expect((await readFile(join(root, "img.png"))).equals(before)).toBe(true);
  });

  it("rejects unknown commits", async () => {
    await writeFile(join(root, "a.md"), "a");
    commit("init");
    await expect(undoCommit(root, "0123456789abcdef0123456789abcdef01234567")).rejects.toMatchObject({ status: 404 });
    await expect(undoCommit(root, "--help")).rejects.toMatchObject({ status: 400 });
  });
});
