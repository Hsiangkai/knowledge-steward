import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VaultError } from "./vault.ts";

/** A saved assistant conversation. Turns are stored as the UI sends them (validated for shape and size). */
export interface Chat {
  id: string;
  title: string;
  provider?: string;
  /** The provider CLI's session, so a reopened chat continues where it left off. */
  sessionId?: string;
  createdAt: string;
  updatedAt: string;
  turns: unknown[];
}

export type ChatSummary = Pick<Chat, "id" | "title" | "provider" | "createdAt" | "updatedAt"> & { turns: number };

const DIR = join(".steward", "chats");
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TITLE = 200;
const MAX_BYTES = 2 * 1024 * 1024;

/** Assistant conversations, one JSON file each in <vault>/.steward/chats/. */
export class ChatStore {
  private now: () => Date;

  constructor(private root: string, opts: { now?: () => Date } = {}) {
    this.now = opts.now ?? (() => new Date());
  }

  private file(id: string): string {
    if (!ID.test(id)) throw new VaultError(`Invalid chat id: ${id}`);
    return join(this.root, DIR, `${id}.json`);
  }

  async list(): Promise<ChatSummary[]> {
    let names: string[];
    try {
      names = await readdir(join(this.root, DIR));
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    const chats = await Promise.all(
      names
        .filter((n) => n.endsWith(".json") && ID.test(n.slice(0, -5)))
        .map((n) => this.get(n.slice(0, -5)).catch(() => null)),
    );
    return chats
      .filter((c): c is Chat => c !== null)
      .map(({ id, title, provider, createdAt, updatedAt, turns }) => ({ id, title, provider, turns: turns.length, createdAt, updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<Chat> {
    try {
      return JSON.parse(await readFile(this.file(id), "utf8")) as Chat;
    } catch (e: any) {
      if (e.code === "ENOENT") throw new VaultError(`Chat not found: ${id}`, 404);
      throw e;
    }
  }

  async save(id: string, data: { title: string; provider?: string; sessionId?: string; turns: unknown[] }): Promise<Chat> {
    const path = this.file(id);
    if (!Array.isArray(data?.turns)) throw new VaultError("turns must be a list");
    const title = String(data.title ?? "").trim() || "Untitled chat";
    if (title.length > MAX_TITLE) throw new VaultError(`title must be at most ${MAX_TITLE} characters`);
    const existing = await this.get(id).catch(() => null);
    const now = this.now().toISOString();
    const chat: Chat = {
      id,
      title,
      ...(data.provider ? { provider: String(data.provider) } : {}),
      ...(data.sessionId ? { sessionId: String(data.sessionId) } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      turns: data.turns,
    };
    const json = JSON.stringify(chat);
    if (Buffer.byteLength(json) > MAX_BYTES) throw new VaultError("This chat is too long to save", 413);
    await mkdir(join(this.root, DIR), { recursive: true });
    await writeFile(`${path}.tmp`, json, "utf8");
    await rename(`${path}.tmp`, path);
    return chat;
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await rm(this.file(id));
  }
}
