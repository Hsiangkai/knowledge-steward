import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VaultError, type TreeNode } from "./vault.ts";

export interface Settings {
  /** Most different cards to study per day (new and review together). */
  dailyCardLimit: number;
  /** Most never-seen cards to introduce per day. */
  newCardsPerDay: number;
  /** Custom order of categories: parent folder path ("" = root) -> child folder names. */
  categoryOrder: Record<string, string[]>;
  /** AI provider id (see server/providers.ts) and model ("" = the provider's default). */
  aiProvider: string;
  aiModel: string;
  /** Hour of the day (server time) for the daily review reminder; -1 = off. */
  reminderHour: number;
}

export const DEFAULT_SETTINGS: Settings = { dailyCardLimit: 100, newCardsPerDay: 20, categoryOrder: {}, aiProvider: "claude", aiModel: "", reminderHour: -1 };

const NUMERIC: (keyof Settings)[] = ["dailyCardLimit", "newCardsPerDay"];
const IDS: (keyof Settings)[] = ["aiProvider", "aiModel"];
const ID = /^[A-Za-z0-9._:-]{0,64}$/;

const parentOf = (p: string) => p.split("/").slice(0, -1).join("/");
const nameOf = (p: string) => p.split("/").pop()!;
const within = (p: string, folder: string) => p === folder || p.startsWith(`${folder}/`);

/** Sort each level's folders: ordered names first, then the rest alphabetically; notes stay last. */
export function applyCategoryOrder(node: TreeNode, order: Record<string, string[]>): TreeNode {
  if (node.type !== "folder") return node;
  const wanted = order[node.path] ?? [];
  const children = (node.children ?? []).map((c) => applyCategoryOrder(c, order));
  const rank = (c: TreeNode) => (c.type === "folder" ? (wanted.includes(c.name) ? wanted.indexOf(c.name) : wanted.length) : Infinity);
  return { ...node, children: children.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(({ c }) => c) };
}

const FILE = join(".steward", "settings.json");
const MAX = 9999;

/** App settings shared by every device, stored inside the vault. */
export class SettingsStore {
  constructor(private root: string) {}

  async get(): Promise<Settings> {
    try {
      const saved = JSON.parse(await readFile(join(this.root, FILE), "utf8"));
      return { ...DEFAULT_SETTINGS, ...saved };
    } catch (e: any) {
      if (e.code === "ENOENT") return { ...DEFAULT_SETTINGS };
      throw e;
    }
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (IDS.includes(key as keyof Settings)) {
        if (typeof value !== "string" || !ID.test(value) || (key === "aiProvider" && !value)) {
          throw new VaultError(`${key} must be a short id (letters, digits, . _ : -)`);
        }
        continue;
      }
      if (key === "reminderHour") {
        if (!Number.isInteger(value) || (value as number) < -1 || (value as number) > 23) {
          throw new VaultError("reminderHour must be -1 (off) or an hour from 0 to 23");
        }
        continue;
      }
      if (!NUMERIC.includes(key as keyof Settings)) throw new VaultError(`Unknown setting: ${key}`);
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX) {
        throw new VaultError(`${key} must be a whole number from 0 to ${MAX}`);
      }
    }
    return this.save({ ...(await this.get()), ...patch });
  }

  private async save(next: Settings): Promise<Settings> {
    const path = join(this.root, FILE);
    await mkdir(join(this.root, ".steward"), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(next, null, 2) + "\n", "utf8");
    await rename(`${path}.tmp`, path);
    return next;
  }

  /** Set the order of the categories directly inside `parent` ("" = root). */
  async setCategoryOrder(parent: string, names: string[]): Promise<Settings> {
    const bad = (n: unknown) => typeof n !== "string" || !n || n.includes("/") || n.startsWith(".");
    if (!Array.isArray(names) || names.some(bad) || new Set(names).size !== names.length) {
      throw new VaultError("names must be distinct category names");
    }
    if (typeof parent !== "string" || parent.split("/").some((s) => s === ".." || s.startsWith("."))) {
      throw new VaultError("Invalid parent category");
    }
    const current = await this.get();
    return this.save({ ...current, categoryOrder: { ...current.categoryOrder, [parent]: names } });
  }

  /** Keep the custom order in step with a rename or move of `from` to `to`. */
  async moveCategory(from: string, to: string): Promise<Settings> {
    const current = await this.get();
    const order: Record<string, string[]> = {};
    for (const [parent, names] of Object.entries(current.categoryOrder)) {
      const key = within(parent, from) ? to + parent.slice(from.length) : parent;
      order[key] = [...names];
    }
    const siblings = order[parentOf(from)];
    if (siblings) {
      const i = siblings.indexOf(nameOf(from));
      if (i >= 0) {
        if (parentOf(from) === parentOf(to)) siblings[i] = nameOf(to);
        else siblings.splice(i, 1);
      }
    }
    return this.save({ ...current, categoryOrder: order });
  }

  /** Forget a deleted category (and everything below it) in the custom order. */
  async removeCategory(path: string): Promise<Settings> {
    const current = await this.get();
    const order = Object.fromEntries(Object.entries(current.categoryOrder).filter(([parent]) => !within(parent, path)));
    if (order[parentOf(path)]) order[parentOf(path)] = order[parentOf(path)].filter((n) => n !== nameOf(path));
    return this.save({ ...current, categoryOrder: order });
  }
}
