export interface TreeNode {
  name: string;
  path: string;
  type: "folder" | "note";
  children?: TreeNode[];
}

export interface SearchHit {
  path: string;
  name: string;
  snippet: string;
}

export type Mode = "ask" | "create" | "expand";

export interface Flashcard {
  id: string;
  notePath: string;
  front: string;
  back: string;
  created: string;
  fsrs: { due: string; state: number; reps: number; lapses: number };
}

export interface QueuedCard extends Flashcard {
  intervals: { again: string; hard: string; good: string; easy: string };
}

export interface ReviewQueue {
  cards: QueuedCard[];
  /** heldBack: due cards over today's limits. */
  counts: { due: number; new: number; total: number; heldBack: number };
}

export interface AssistantInfo {
  provider: { id: string; name: string } | null;
  model: string;
  providers: { id: string; name: string; available: boolean; models: { id: string; label: string }[] }[];
}

export interface Version {
  hash: string;
  short: string;
  author: string;
  date: string;
  subject: string;
  path: string;
  byAssistant: boolean;
}

export interface ChatSummary {
  id: string;
  title: string;
  provider?: string;
  turns: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatRecord extends Omit<ChatSummary, "turns"> {
  sessionId?: string;
  turns: unknown[];
}

export interface CategoryCount {
  /** Folder path; "" is the whole library. */
  category: string;
  due: number;
  new: number;
  total: number;
}

export interface Settings {
  dailyCardLimit: number;
  newCardsPerDay: number;
  aiProvider: string;
  aiModel: string;
  /** Hour of the daily review reminder (server time); -1 = off. */
  reminderHour: number;
}

export interface NoteRef {
  path: string;
  name: string;
}

export interface Backlink extends NoteRef {
  snippet: string;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface NoteStats {
  notes: number;
  words: number;
  categories: number;
  tags: number;
  untagged: number;
  links: number;
  orphans: NoteRef[];
  byCategory: { category: string; notes: number; words: number }[];
  mostLinked: (NoteRef & { count: number })[];
  largest: (NoteRef & { words: number })[];
  recent: (NoteRef & { modified: string })[];
  weekly: { week: string; count: number }[];
}

export interface ReviewStats {
  cards: { total: number; new: number; learning: number; review: number; relearning: number; mature: number };
  reviews: {
    today: number;
    total: number;
    streak: number;
    retention: number | null;
    daily: { date: string; count: number; again: number }[];
  };
  forecast: { date: string; count: number }[];
}

export type CardDraft = { front: string; back: string };

/** FSRS grades. */
export const GRADES = [
  { grade: 1, key: "again", label: "Again" },
  { grade: 2, key: "hard", label: "Hard" },
  { grade: 3, key: "good", label: "Good" },
  { grade: 4, key: "easy", label: "Easy" },
] as const;

export type AssistantEvent =
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; detail: string }
  | { type: "done"; sessionId?: string; isError: boolean; changedFiles: string[] }
  | { type: "commit"; hash: string; message: string }
  | { type: "error"; message: string };

import { request } from "./http.ts";
import type { GraphData } from "./graph.ts";
import type { SharedItem } from "./share.ts";

export interface Account {
  email: string | null;
  auth: "cf-access" | "token" | "none";
  /** False when AUTH=token and this browser hasn't signed in. */
  authenticated: boolean;
  logoutUrl: string | null;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body as T;
}

const q = (s: string) => encodeURIComponent(s);

/** API root, relative to where the app is served (e.g. "/" in dev, "/knowledge/" in production). */
const API = `${import.meta.env.BASE_URL}api`;

export const api = {
  eventsUrl: `${API}/events`,
  me: () => request(`${API}/me`).then((r) => json<Account>(r)),
  login: (token: string) =>
    request(`${API}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).then((r) => json<{ authenticated: boolean }>(r)),
  logout: () => request(`${API}/logout`, { method: "POST" }).then((r) => json<{ authenticated: boolean }>(r)),
  tree: () => request(`${API}/tree`).then((r) => json<TreeNode>(r)),
  note: (path: string) => request(`${API}/note?path=${q(path)}`).then((r) => json<{ path: string; content: string }>(r)),
  save: (path: string, content: string) =>
    request(`${API}/note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    }).then((r) => json<{ path: string }>(r)),
  /** Create-only: fails with "already exists" instead of overwriting. */
  create: (path: string, content: string) =>
    request(`${API}/note`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    }).then((r) => json<{ path: string }>(r)),
  remove: (path: string) =>
    request(`${API}/note?path=${q(path)}`, { method: "DELETE" }).then((r) => json<{ path: string; trashedTo: string }>(r)),
  /** Upload a file into the vault's attachments/ folder for the assistant. */
  uploadAttachment: (file: File) =>
    request(`${API}/attachments?name=${q(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    }).then((r) => json<{ path: string; name: string; size: number }>(r)),
  deleteAttachment: (path: string) =>
    request(`${API}/attachments?path=${q(path)}`, { method: "DELETE" }).then((r) => json<{ path: string }>(r)),
  attachmentUrl: (path: string) => `${API}/attachment?target=${q(path)}&from=`,
  history: (path: string) => request(`${API}/history?path=${q(path)}`).then((r) => json<{ available: boolean; versions: Version[] }>(r)),
  historyVersion: (path: string, hash: string) =>
    request(`${API}/history/version?path=${q(path)}&hash=${q(hash)}`).then((r) => json<{ content: string; diff: string }>(r)),
  restoreVersion: (path: string, hash: string) =>
    request(`${API}/history/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, hash }),
    }).then((r) => json<{ commit: string | null }>(r)),
  undo: (hash: string) =>
    request(`${API}/history/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hash }),
    }).then((r) => json<{ files: string[]; commit: string | null }>(r)),
  share: (id: string) => request(`${API}/share/${q(id)}`).then((r) => json<SharedItem>(r)),
  push: () => request(`${API}/push`).then((r) => json<{ publicKey: string; devices: number }>(r)),
  pushSubscribe: (sub: PushSubscriptionJSON) =>
    request(`${API}/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sub),
    }).then((r) => json<{ devices: number }>(r)),
  pushUnsubscribe: (endpoint: string) =>
    request(`${API}/push/unsubscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    }).then((r) => json<{ devices: number }>(r)),
  pushTest: () => request(`${API}/push/test`, { method: "POST" }).then((r) => json<{ sent: number; removed: number }>(r)),
  chats: () => request(`${API}/chats`).then((r) => json<ChatSummary[]>(r)),
  chat: (id: string) => request(`${API}/chats/${q(id)}`).then((r) => json<ChatRecord>(r)),
  saveChat: (id: string, body: { title: string; provider?: string; sessionId?: string; turns: unknown[] }) =>
    request(`${API}/chats/${q(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<ChatRecord>(r)),
  deleteChat: (id: string) => request(`${API}/chats/${q(id)}`, { method: "DELETE" }).then((r) => json<{ id: string }>(r)),
  moveNote: (from: string, to: string) =>
    request(`${API}/note/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to }),
    }).then((r) => json<{ path: string; updatedNotes: string[]; cards: number; commit: string | null }>(r)),
  moveCategory: (from: string, to: string) =>
    request(`${API}/category/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to }),
    }).then((r) => json<{ path: string; updatedNotes: string[]; cards: number; commit: string | null }>(r)),
  deleteCategory: (path: string) =>
    request(`${API}/category?path=${q(path)}`, { method: "DELETE" }).then((r) =>
      json<{ path: string; notes: number; trashedTo: string | null; commit: string | null }>(r),
    ),
  setCategoryOrder: (parent: string, names: string[]) =>
    request(`${API}/category/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parent, names }),
    }).then((r) => json<{ categoryOrder: Record<string, string[]> }>(r)),
  createCategory: (path: string) =>
    request(`${API}/category`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    }).then((r) => json<{ path: string }>(r)),
  cards: (note?: string) => request(`${API}/cards${note ? `?note=${q(note)}` : ""}`).then((r) => json<Flashcard[]>(r)),
  generateCards: (notePath: string, signal?: AbortSignal) =>
    request(`${API}/cards/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notePath }),
      signal,
    }).then((r) => json<{ cards: CardDraft[] }>(r)),
  addCards: (notePath: string, cards: CardDraft[]) =>
    request(`${API}/cards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notePath, cards }),
    }).then((r) => json<Flashcard[]>(r)),
  deleteCard: (id: string) => request(`${API}/cards/${q(id)}`, { method: "DELETE" }).then((r) => json<{ id: string }>(r)),
  reviewCard: (id: string, grade: number) =>
    request(`${API}/cards/${q(id)}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grade }),
    }).then((r) => json<Flashcard>(r)),
  queue: (category = "") =>
    request(`${API}/review${category ? `?category=${q(category)}` : ""}`).then((r) => json<ReviewQueue>(r)),
  reviewCategories: () => request(`${API}/review/categories`).then((r) => json<CategoryCount[]>(r)),
  backlinks: (path: string) => request(`${API}/backlinks?path=${q(path)}`).then((r) => json<Backlink[]>(r)),
  tags: () => request(`${API}/tags`).then((r) => json<TagCount[]>(r)),
  tagNotes: (tag: string) => request(`${API}/tags/notes?tag=${q(tag)}`).then((r) => json<NoteRef[]>(r)),
  assistant: () => request(`${API}/assistant`).then((r) => json<AssistantInfo>(r)),
  settings: () => request(`${API}/settings`).then((r) => json<Settings>(r)),
  saveSettings: (patch: Partial<Settings>) =>
    request(`${API}/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<Settings>(r)),
  graph: () => request(`${API}/graph`).then((r) => json<GraphData>(r)),
  noteStats: () => request(`${API}/stats/notes`).then((r) => json<NoteStats>(r)),
  reviewStats: (days: number) => request(`${API}/stats/review?days=${days}`).then((r) => json<ReviewStats>(r)),
  search: (term: string) => request(`${API}/search?q=${q(term)}`).then((r) => json<SearchHit[]>(r)),
  resolve: (target: string) => request(`${API}/resolve?target=${q(target)}`).then((r) => json<{ path: string | null }>(r)),
};

export async function streamClaude(
  body: { mode: Mode; prompt: string; notePath?: string; category?: string; sessionId?: string; attachments?: string[] },
  onEvent: (e: AssistantEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await request(`${API}/assistant`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? res.statusText);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (chunk.startsWith("data: ")) onEvent(JSON.parse(chunk.slice(6)));
    }
  }
}
