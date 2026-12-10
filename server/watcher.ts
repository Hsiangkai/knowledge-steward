import { watch, type FSWatcher } from "node:fs";
import { sep } from "node:path";

/** True for vault-relative paths that affect the tree or a note: .md files and folders, not hidden. */
export function isVaultChange(rel: string): boolean {
  if (!rel) return false;
  const parts = rel.split("/");
  if (parts.some((p) => p.startsWith("."))) return false;
  const last = parts[parts.length - 1];
  return last.endsWith(".md") || !last.includes(".");
}

export type ChangeListener = (paths: string[]) => void;

export interface ChangeSource {
  subscribe(fn: ChangeListener): () => void;
}

/** Watches the vault recursively and reports debounced batches of changed paths. */
export class VaultWatcher implements ChangeSource {
  private listeners = new Set<ChangeListener>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private fsw: FSWatcher | undefined;

  constructor(private root: string, private delayMs = 200) {}

  start(): void {
    this.fsw = watch(this.root, { recursive: true }, (_event, name) => {
      if (!name) return;
      const rel = name.toString().split(sep).join("/");
      if (!isVaultChange(rel)) return;
      this.pending.add(rel);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), this.delayMs);
    });
  }

  private flush(): void {
    const paths = [...this.pending];
    this.pending.clear();
    for (const fn of [...this.listeners]) fn(paths);
  }

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close(): void {
    clearTimeout(this.timer);
    this.fsw?.close();
    this.listeners.clear();
  }
}
