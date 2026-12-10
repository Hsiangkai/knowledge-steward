import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { AssistantEvent, AssistantRequest, AssistantRunner } from "./assistant.ts";

const exec = promisify(execFile);

const git = async (cwd: string, args: string[]) => (await exec("git", args, { cwd })).stdout.trim();

const SUBJECT_MAX = 72;

export function commitMessage(
  req: Pick<AssistantRequest, "mode" | "prompt" | "notePath">,
  files: string[],
  provider = "Claude",
): string {
  const topic = req.prompt.split("\n")[0].trim() || req.notePath || "";
  let subject = `${provider} ${req.mode}: ${topic}`;
  if (subject.length > SUBJECT_MAX) subject = subject.slice(0, SUBJECT_MAX - 3) + "...";
  return `${subject}\n\n${files.map((f) => `- ${f}`).join("\n")}`;
}

/** Keep only vault-relative paths that are not hidden and do not escape the vault. */
function safePaths(files: string[]): string[] {
  return files
    .filter((f) => f && !isAbsolute(f))
    .map((f) => normalize(f).split(sep).join("/"))
    .filter((f) => !f.split("/").some((p) => p === ".." || p.startsWith(".")));
}

/**
 * Commit exactly `files` in the vault repo, leaving any other staged or unstaged
 * changes alone. Returns the short hash, or null when there is nothing to commit
 * or the vault is not a git repository.
 */
/** Pending commit per vault: git allows one commit at a time per repository. */
const queues = new Map<string, Promise<unknown>>();

export function autoCommit(root: string, files: string[], message: string): Promise<string | null> {
  const run = (queues.get(root) ?? Promise.resolve()).then(() => commitNow(root, files, message));
  queues.set(root, run.catch(() => undefined));
  return run;
}

async function commitNow(root: string, files: string[], message: string): Promise<string | null> {
  const paths = safePaths(files);
  if (!paths.length) return null;
  try {
    await git(root, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return null;
  }
  if (!(await git(root, ["status", "--porcelain", "--", ...paths]))) return null;
  // After a rename the old path is gone from disk; only paths git still tracks or that exist may be added.
  const present: string[] = [];
  for (const p of paths) {
    const onDisk = await access(join(root, p)).then(() => true, () => false);
    if (onDisk || (await git(root, ["ls-files", "--", p]))) present.push(p);
  }
  if (!present.length) return null;
  await git(root, ["add", "-A", "--", ...present]);
  await git(root, ["commit", "--only", "-m", message, "--", ...present]);
  return git(root, ["rev-parse", "--short", "HEAD"]);
}

/** Wrap a runner so the files Claude wrote are committed before `done` is emitted. */
export function withAutoCommit(runner: AssistantRunner, root: string, provider = "Claude"): AssistantRunner {
  return async (req, emit, signal) => {
    let done: Extract<AssistantEvent, { type: "done" }> | undefined;
    await runner(req, (e) => (e.type === "done" ? (done = e) : emit(e)), signal);
    if (!done) return;
    if (done.changedFiles.length) {
      const message = commitMessage(req, done.changedFiles, provider);
      try {
        const hash = await autoCommit(root, done.changedFiles, message);
        if (hash) emit({ type: "commit", hash, message: message.split("\n")[0] });
      } catch (err: any) {
        emit({ type: "error", message: `Auto-commit failed: ${err.stderr?.trim() || err.message}` });
      }
    }
    emit(done);
  };
}
