import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { autoCommit } from "./git.ts";
import { VaultError } from "./vault.ts";

// A note's history, read from the vault's git repository: list versions, show one, restore one,
// and undo a whole commit (an assistant run) without touching unrelated or later changes.

const exec = promisify(execFile);
const MAX = 64 * 1024 * 1024;
const git = async (root: string, args: string[]) => (await exec("git", args, { cwd: root, maxBuffer: MAX })).stdout;
/** File contents as raw bytes, so binary files (e.g. images) survive an undo. */
const gitBytes = async (root: string, args: string[]) =>
  (await exec("git", args, { cwd: root, maxBuffer: MAX, encoding: "buffer" })).stdout as Buffer;

export interface Version {
  hash: string;
  short: string;
  author: string;
  /** ISO 8601 author date. */
  date: string;
  subject: string;
  /** The note's path in this version (notes can be renamed or moved). */
  path: string;
  /** Made by an assistant run ("<Provider> ask|create|expand: ..."). */
  byAssistant: boolean;
}

const ASSISTANT_SUBJECT = /^[A-Z][\w.-]* (ask|create|expand): /;
const HASH = /^[0-9a-f]{7,40}$/;

export async function hasHistory(root: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--is-inside-work-tree"]);
    return true;
  } catch {
    return false;
  }
}

/** Versions of a note, newest first, following renames. Empty when it has never been committed. */
export async function noteHistory(root: string, path: string, limit = 100): Promise<Version[]> {
  if (!(await hasHistory(root))) return [];
  let out: string;
  try {
    out = await git(root, ["log", "--follow", `-n${limit}`, "--name-only", "--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s", "--", path]);
  } catch {
    return []; // e.g. no commits yet
  }
  return out
    .split("\x1e")
    .filter((r) => r.trim())
    .map((record) => {
      const [header, ...names] = record.split("\n");
      const [hash, short, author, date, subject] = header.split("\x1f");
      const notePath = names.map((n) => n.trim()).filter(Boolean).pop() ?? path;
      return { hash, short, author, date, subject, path: notePath, byAssistant: ASSISTANT_SUBJECT.test(subject) };
    });
}

async function findVersion(root: string, path: string, hash: string): Promise<{ version: Version; previous?: Version }> {
  if (!HASH.test(hash)) throw new VaultError(`Invalid version id: ${hash}`);
  const versions = await noteHistory(root, path);
  const i = versions.findIndex((v) => v.hash.startsWith(hash));
  if (i < 0) throw new VaultError(`Version ${hash} is not part of ${path}'s history`, 404);
  return { version: versions[i], previous: versions[i + 1] };
}

/** A version's full content and the change it made to the note (unified diff). */
export async function versionAt(root: string, path: string, hash: string): Promise<{ content: string; diff: string }> {
  const { version, previous } = await findVersion(root, path, hash);
  const content = await git(root, ["show", `${version.hash}:${version.path}`]).catch(() => "");
  const paths = [...new Set([previous?.path, version.path].filter(Boolean) as string[])];
  const diff = await git(root, ["show", "-M", "--format=", version.hash, "--", ...paths]);
  return { content, diff };
}

/** Write an earlier version back to the note's current path and commit it; returns the commit. */
export async function restoreVersion(root: string, path: string, hash: string): Promise<string | null> {
  const { version } = await findVersion(root, path, hash);
  const content = await git(root, ["show", `${version.hash}:${version.path}`]);
  await writeFile(join(root, path), content, "utf8");
  return autoCommit(root, [path], `Restore ${path} to ${version.short}`);
}

/**
 * Undo a commit by putting each file it touched back the way it was before (deleting files it
 * created). Refuses with 409 if any of those files changed since, so later edits are never lost.
 */
export async function undoCommit(root: string, hash: string): Promise<{ files: string[]; commit: string | null }> {
  if (!HASH.test(hash)) throw new VaultError(`Invalid commit id: ${hash}`);
  let info: string;
  try {
    info = await git(root, ["show", "--no-renames", "--name-status", "--format=%H%x1f%h%x1f%s", hash]);
  } catch {
    throw new VaultError(`Commit not found: ${hash}`, 404);
  }
  const [header, ...lines] = info.trim().split("\n");
  const [full, short, subject] = header.split("\x1f");
  const changes = lines
    .filter(Boolean)
    .map((l) => {
      const [status, file] = l.split("\t");
      return { status: status[0], file };
    })
    .filter((c) => !c.file.split("/").some((part) => part.startsWith(".")));

  const at = (rev: string, file: string) => gitBytes(root, ["show", `${rev}:${file}`]).catch(() => null);
  const current = (file: string) => readFile(join(root, file)).catch(() => null);
  const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));

  const changedSince: string[] = [];
  for (const { status, file } of changes) {
    const now = await current(file);
    const expected = status === "D" ? null : await at(full, file);
    if (!same(now, expected)) changedSince.push(file);
  }
  if (changedSince.length) {
    throw new VaultError(
      `Can't undo: ${changedSince.join(", ")} changed after this run. Restore an earlier version from the note's history instead.`,
      409,
    );
  }

  for (const { status, file } of changes) {
    if (status === "A") {
      await rm(join(root, file), { force: true });
    } else {
      const before = await at(`${full}^`, file);
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), before ?? Buffer.alloc(0));
    }
  }
  const files = changes.map((c) => c.file);
  return { files, commit: await autoCommit(root, files, `Undo ${short}: ${subject}`) };
}
