import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/app.ts";
import { Vault } from "../server/vault.ts";
import type { AssistantRequest, AssistantRunner } from "../server/assistant.ts";
import type { AiProvider } from "../server/providers.ts";
import { autoCommit } from "../server/git.ts";
import { execFileSync } from "node:child_process";
import { CardStore } from "../server/cards.ts";
import { SettingsStore } from "../server/settings.ts";
import { ChatStore } from "../server/chats.ts";
import { PushStore } from "../server/push.ts";
import type { CardGenerator, CardRequest } from "../server/cardgen.ts";

let root: string;
let app: FastifyInstance;
let lastReq: AssistantRequest | undefined;
let lastCardReq: CardRequest | undefined;

const fakeGenerator: CardGenerator = async (req) => {
  lastCardReq = req;
  return [{ front: "What does Linalg mean?", back: "Linear algebra dialect." }];
};

const fakeRunner: AssistantRunner = async (req, emit) => {
  lastReq = req;
  emit({ type: "session", sessionId: "sess-1" });
  emit({ type: "text", text: "Hello" });
  emit({ type: "done", sessionId: "sess-1", isError: false, changedFiles: ["a.md"] });
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ks-app-"));
  await mkdir(join(root, "mlir"));
  await writeFile(join(root, "mlir", "Dialects.md"), "Linalg");
  lastReq = undefined;
  lastCardReq = undefined;
  app = buildApp({
    vault: new Vault(root),
    runner: fakeRunner,
    cards: new CardStore(root, { fuzz: false }),
    generateCards: fakeGenerator,
    settings: new SettingsStore(root),
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("vault routes", () => {
  it("GET /api/tree returns the tree", async () => {
    const res = await app.inject({ method: "GET", url: "/api/tree" });
    expect(res.statusCode).toBe(200);
    expect(res.json().children[0].name).toBe("mlir");
  });

  it("GET /api/note returns note content", async () => {
    const res = await app.inject({ method: "GET", url: "/api/note?path=mlir/Dialects.md" });
    expect(res.json()).toEqual({ path: "mlir/Dialects.md", content: "Linalg" });
  });

  it("GET /api/note returns 404 for missing and 400 for invalid paths", async () => {
    expect((await app.inject({ method: "GET", url: "/api/note?path=nope.md" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/note?path=../x.md" })).statusCode).toBe(400);
  });

  it("PUT /api/note writes a note", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/note",
      payload: { path: "rust/Async.md", content: "tokio" },
    });
    expect(res.statusCode).toBe(200);
    expect(await readFile(join(root, "rust/Async.md"), "utf8")).toBe("tokio");
  });

  it("POST /api/note creates a note but never overwrites", async () => {
    const res = await app.inject({ method: "POST", url: "/api/note", payload: { path: "answers/Q.md", content: "a" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ path: "answers/Q.md" });
    const dup = await app.inject({ method: "POST", url: "/api/note", payload: { path: "mlir/Dialects.md", content: "x" } });
    expect(dup.statusCode).toBe(409);
    expect(await readFile(join(root, "mlir/Dialects.md"), "utf8")).toBe("Linalg");
  });

  it("DELETE /api/note moves the note to .trash", async () => {
    const res = await app.inject({ method: "DELETE", url: "/api/note?path=mlir/Dialects.md" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ path: "mlir/Dialects.md", trashedTo: ".trash/mlir/Dialects.md" });
    expect((await app.inject({ method: "GET", url: "/api/note?path=mlir/Dialects.md" })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: "/api/note?path=mlir/Dialects.md" })).statusCode).toBe(404);
  });

  it("POST /api/category creates a folder", async () => {
    const res = await app.inject({ method: "POST", url: "/api/category", payload: { path: "rust" } });
    expect(res.statusCode).toBe(200);
    const tree = (await app.inject({ method: "GET", url: "/api/tree" })).json();
    expect(tree.children.map((c: any) => c.name)).toContain("rust");
  });

  it("GET /api/search finds notes", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=linalg" });
    expect(res.json()[0].path).toBe("mlir/Dialects.md");
  });

  it("GET /api/resolve resolves wikilinks", async () => {
    const res = await app.inject({ method: "GET", url: "/api/resolve?target=Dialects" });
    expect(res.json()).toEqual({ path: "mlir/Dialects.md" });
  });
});

describe("events route", () => {
  it("streams vault change notifications as server-sent events", async () => {
    let listener: ((paths: string[]) => void) | undefined;
    const watcher = {
      subscribe(fn: (paths: string[]) => void) {
        listener = fn;
        return () => (listener = undefined);
      },
    };
    const live = buildApp({ vault: new Vault(root), runner: fakeRunner, watcher });
    const address = await live.listen({ port: 0, host: "127.0.0.1" });
    try {
      const res = await fetch(`${address}/api/events`);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      while (!listener) await new Promise((r) => setTimeout(r, 10));
      listener(["mlir/Dialects.md"]);
      while (!buf.includes("Dialects")) buf += (await reader.read()).value;
      expect(buf).toContain(`data: ${JSON.stringify({ type: "vault-change", paths: ["mlir/Dialects.md"] })}\n\n`);
      await reader.cancel();
      // the subscription is released once the client disconnects
      for (let i = 0; i < 50 && listener; i++) await new Promise((r) => setTimeout(r, 10));
      expect(listener).toBeUndefined();
    } finally {
      await live.close();
    }
  });
});

describe("claude route", () => {
  it("streams runner events as server-sent events", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      payload: { mode: "ask", prompt: "hi", sessionId: "prev" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = res.body
      .split("\n\n")
      .filter(Boolean)
      .map((chunk) => JSON.parse(chunk.replace(/^data: /, "")));
    expect(events).toEqual([
      { type: "session", sessionId: "sess-1" },
      { type: "text", text: "Hello" },
      { type: "done", sessionId: "sess-1", isError: false, changedFiles: ["a.md"] },
    ]);
    expect(lastReq).toEqual({ mode: "ask", prompt: "hi", sessionId: "prev" });
  });

  it("rejects invalid modes and expand without a note", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/assistant", payload: { mode: "rm", prompt: "x" } });
    expect(bad.statusCode).toBe(400);
    const noNote = await app.inject({ method: "POST", url: "/api/assistant", payload: { mode: "expand", prompt: "" } });
    expect(noNote.statusCode).toBe(400);
  });
});

describe("deployment options", () => {
  let dist: string;
  beforeEach(async () => {
    dist = await mkdtemp(join(tmpdir(), "ks-dist-"));
    await writeFile(join(dist, "index.html"), "<html>app</html>");
    await mkdir(join(dist, "assets"));
    await writeFile(join(dist, "assets", "a.js"), "console.log(1)");
  });
  afterEach(async () => {
    await rm(dist, { recursive: true, force: true });
  });

  it("serves API and app under a base path", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, basePath: "/knowledge", staticDir: dist });
    try {
      expect((await a.inject({ method: "GET", url: "/knowledge/api/tree" })).statusCode).toBe(200);
      expect((await a.inject({ method: "GET", url: "/api/tree" })).statusCode).toBe(404);
      const index = await a.inject({ method: "GET", url: "/knowledge/" });
      expect(index.body).toBe("<html>app</html>");
      expect((await a.inject({ method: "GET", url: "/knowledge/assets/a.js" })).body).toBe("console.log(1)");
      const bare = await a.inject({ method: "GET", url: "/knowledge" });
      expect(bare.statusCode).toBe(301);
      expect(bare.headers.location).toBe("/knowledge/");
    } finally {
      await a.close();
    }
  });

  it("requires the Cloudflare Access email header when allowedEmail is set", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, allowedEmail: "Me@Example.com" });
    try {
      const h = "cf-access-authenticated-user-email";
      expect((await a.inject({ method: "GET", url: "/api/tree" })).statusCode).toBe(403);
      expect((await a.inject({ method: "GET", url: "/api/tree", headers: { [h]: "other@example.com" } })).statusCode).toBe(403);
      expect((await a.inject({ method: "GET", url: "/api/tree", headers: { [h]: "me@example.com" } })).statusCode).toBe(200);
      const claude = await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "x" } });
      expect(claude.statusCode).toBe(403);
      expect(lastReq).toBeUndefined();
    } finally {
      await a.close();
    }
  });
});

describe("claude keepalive", () => {
  it("sends comment pings while a run is silent", async () => {
    const slow: AssistantRunner = async (_req, emit) => {
      await new Promise((r) => setTimeout(r, 120));
      emit({ type: "done", isError: false, changedFiles: [] });
    };
    const a = buildApp({ vault: new Vault(root), runner: slow, keepAliveMs: 30 });
    try {
      const res = await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "x" } });
      expect(res.body).toMatch(/^: ping\n\n/m);
      expect(res.body).toContain('"type":"done"');
    } finally {
      await a.close();
    }
  });
});

describe("card routes", () => {
  const add = (notePath: string, cards: { front: string; back: string }[]) =>
    app.inject({ method: "POST", url: "/api/cards", payload: { notePath, cards } });

  it("generates cards from a note without saving them, passing existing fronts", async () => {
    await add("mlir/Dialects.md", [{ front: "Existing?", back: "Yes." }]);
    const res = await app.inject({ method: "POST", url: "/api/cards/generate", payload: { notePath: "mlir/Dialects.md" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cards: [{ front: "What does Linalg mean?", back: "Linear algebra dialect." }] });
    expect(lastCardReq).toEqual({ notePath: "mlir/Dialects.md", content: "Linalg", existing: ["Existing?"] });
    expect((await app.inject({ method: "GET", url: "/api/cards?note=mlir/Dialects.md" })).json()).toHaveLength(1);
  });

  it("404s when generating for a missing note", async () => {
    const res = await app.inject({ method: "POST", url: "/api/cards/generate", payload: { notePath: "nope.md" } });
    expect(res.statusCode).toBe(404);
  });

  it("surfaces generator failures as 502", async () => {
    const failing = buildApp({
      vault: new Vault(root),
      runner: fakeRunner,
      cards: new CardStore(root),
      generateCards: async () => {
        throw new Error("Claude returned no cards for this note.");
      },
    });
    try {
      const res = await failing.inject({ method: "POST", url: "/api/cards/generate", payload: { notePath: "mlir/Dialects.md" } });
      expect(res.statusCode).toBe(502);
      expect(res.json().error).toContain("no cards");
    } finally {
      await failing.close();
    }
  });

  it("adds, lists, reviews and deletes cards", async () => {
    const added = await add("mlir/Dialects.md", [{ front: "Q", back: "A" }]);
    expect(added.statusCode).toBe(200);
    const [card] = added.json();

    const queue = (await app.inject({ method: "GET", url: "/api/review" })).json();
    expect(queue.counts).toEqual({ due: 1, new: 1, total: 1, heldBack: 0 });
    expect(queue.cards[0]).toMatchObject({ id: card.id, front: "Q", back: "A" });
    expect(queue.cards[0].intervals.good).toBeTruthy();

    const reviewed = await app.inject({ method: "POST", url: `/api/cards/${card.id}/review`, payload: { grade: 4 } });
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json().fsrs.reps).toBe(1);
    expect((await app.inject({ method: "GET", url: "/api/review" })).json().counts.due).toBe(0);

    expect((await app.inject({ method: "POST", url: `/api/cards/${card.id}/review`, payload: { grade: 9 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: `/api/cards/${card.id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/cards" })).json()).toEqual([]);
    expect((await app.inject({ method: "DELETE", url: `/api/cards/${card.id}` })).statusCode).toBe(404);
  });

  it("validates card payloads", async () => {
    expect((await add("../x.md", [{ front: "Q", back: "A" }])).statusCode).toBe(400);
    const bad = await app.inject({ method: "POST", url: "/api/cards", payload: { notePath: "a.md", cards: "nope" } });
    expect(bad.statusCode).toBe(400);
  });
});

describe("account route", () => {
  it("reports no login when auth is disabled", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.json()).toEqual({ email: null, auth: "none", authenticated: true, logoutUrl: null });
  });

  it("reports the Cloudflare Access user and logout URL when auth is enabled", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, allowedEmail: "me@example.com" });
    try {
      const res = await a.inject({
        method: "GET",
        url: "/api/me",
        headers: { "cf-access-authenticated-user-email": "Me@Example.com" },
      });
      expect(res.json()).toEqual({ email: "Me@Example.com", auth: "cf-access", authenticated: true, logoutUrl: "/cdn-cgi/access/logout" });
    } finally {
      await a.close();
    }
  });
});

describe("backlink and tag routes", () => {
  beforeEach(async () => {
    await writeFile(join(root, "mlir", "Linalg.md"), "---\ntags: [mlir]\n---\nBuilt on [[Dialects]]. #compiler");
  });

  it("GET /api/backlinks lists linking notes", async () => {
    const res = await app.inject({ method: "GET", url: "/api/backlinks?path=mlir/Dialects.md" });
    expect(res.json()).toEqual([{ path: "mlir/Linalg.md", name: "Linalg", snippet: "Built on [[Dialects]]. #compiler" }]);
    expect((await app.inject({ method: "GET", url: "/api/backlinks?path=../x.md" })).statusCode).toBe(400);
  });

  it("GET /api/tags counts tags and GET /api/tags/notes lists a tag's notes", async () => {
    expect((await app.inject({ method: "GET", url: "/api/tags" })).json()).toEqual([
      { tag: "compiler", count: 1 },
      { tag: "mlir", count: 1 },
    ]);
    const notes = await app.inject({ method: "GET", url: "/api/tags/notes?tag=mlir" });
    expect(notes.json()).toEqual([{ path: "mlir/Linalg.md", name: "Linalg" }]);
  });
});

describe("stats routes", () => {
  it("GET /api/stats/notes summarizes the vault", async () => {
    const s = (await app.inject({ method: "GET", url: "/api/stats/notes" })).json();
    expect(s).toMatchObject({ notes: 1, words: 1, categories: 1 });
    expect(s.weekly).toHaveLength(12);
  });

  it("GET /api/stats/review summarizes cards and reviews for a window", async () => {
    const [card] = (
      await app.inject({ method: "POST", url: "/api/cards", payload: { notePath: "mlir/Dialects.md", cards: [{ front: "Q", back: "A" }] } })
    ).json();
    await app.inject({ method: "POST", url: `/api/cards/${card.id}/review`, payload: { grade: 3 } });
    const s = (await app.inject({ method: "GET", url: "/api/stats/review?days=14" })).json();
    expect(s.cards.total).toBe(1);
    expect(s.reviews).toMatchObject({ today: 1, total: 1, streak: 1 });
    expect(s.reviews.daily).toHaveLength(14);
    expect((await app.inject({ method: "GET", url: "/api/stats/review?days=9999" })).json().reviews.daily).toHaveLength(365);
  });
});

describe("graph route", () => {
  it("GET /api/graph returns nodes and edges", async () => {
    await writeFile(join(root, "mlir", "Linalg.md"), "See [[Dialects]].");
    const g = (await app.inject({ method: "GET", url: "/api/graph" })).json();
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(["mlir/Dialects.md", "mlir/Linalg.md"]);
    expect(g.edges).toEqual([{ source: "mlir/Dialects.md", target: "mlir/Linalg.md" }]);
  });
});

describe("attachment route", () => {
  it("serves vault images with their content type", async () => {
    await writeFile(join(root, "mlir", "pic.png"), "PNGDATA");
    const res = await app.inject({ method: "GET", url: "/api/attachment?target=pic.png&from=mlir/Dialects.md" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.body).toBe("PNGDATA");
    expect((await app.inject({ method: "GET", url: "/api/attachment?target=nope.png&from=x.md" })).statusCode).toBe(404);
  });
});

describe("settings routes", () => {
  it("GET /api/settings returns defaults and PUT saves valid changes", async () => {
    expect((await app.inject({ method: "GET", url: "/api/settings" })).json()).toEqual({ dailyCardLimit: 100, newCardsPerDay: 20, categoryOrder: {}, aiProvider: "claude", aiModel: "", reminderHour: -1 });
    const res = await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardsPerDay: 1 } });
    expect(res.json()).toEqual({ dailyCardLimit: 100, newCardsPerDay: 1, categoryOrder: {}, aiProvider: "claude", aiModel: "", reminderHour: -1 });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardsPerDay: -3 } })).statusCode).toBe(400);
  });

  it("GET /api/review applies the daily limits from settings", async () => {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardsPerDay: 1 } });
    await app.inject({
      method: "POST",
      url: "/api/cards",
      payload: { notePath: "mlir/Dialects.md", cards: [{ front: "Q1", back: "A" }, { front: "Q2", back: "A" }] },
    });
    const q = (await app.inject({ method: "GET", url: "/api/review" })).json();
    expect(q.counts).toEqual({ due: 1, new: 1, total: 2, heldBack: 1 });
  });
});

describe("category management routes", () => {
  let commits: { files: string[]; message: string }[];
  let managed: FastifyInstance;
  let cards: CardStore;
  let settings: SettingsStore;

  beforeEach(async () => {
    commits = [];
    cards = new CardStore(root, { fuzz: false });
    settings = new SettingsStore(root);
    managed = buildApp({
      vault: new Vault(root),
      runner: fakeRunner,
      cards,
      settings,
      commit: async (files, message) => {
        commits.push({ files, message });
        return "abc1234";
      },
    });
    await mkdir(join(root, "app"));
    await writeFile(join(root, "Inbox.md"), "See [[mlir/Dialects]].");
  });
  afterEach(async () => {
    await managed.close();
  });

  it("POST /api/category/move renames, fixes links and cards, updates order, and commits", async () => {
    await cards.add("mlir/Dialects.md", [{ front: "Q", back: "A" }]);
    await settings.setCategoryOrder("", ["mlir", "app"]);
    const res = await managed.inject({ method: "POST", url: "/api/category/move", payload: { from: "mlir", to: "compiler" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ path: "compiler", updatedNotes: ["Inbox.md"], cards: 1, commit: "abc1234" });
    expect(await readFile(join(root, "Inbox.md"), "utf8")).toBe("See [[compiler/Dialects]].");
    expect((await cards.list())[0].notePath).toBe("compiler/Dialects.md");
    expect((await settings.get()).categoryOrder[""]).toEqual(["compiler", "app"]);
    expect(commits).toEqual([{ files: ["mlir", "compiler", "Inbox.md"], message: "Move category mlir -> compiler" }]);
    const tree = (await managed.inject({ method: "GET", url: "/api/tree" })).json();
    expect(tree.children.map((c: { name: string }) => c.name)).toEqual(["compiler", "app", "Inbox"]);
  });

  it("POST /api/note/move renames a note, fixes links and cards, and commits", async () => {
    await cards.add("mlir/Dialects.md", [{ front: "Q", back: "A" }]);
    const res = await managed.inject({ method: "POST", url: "/api/note/move", payload: { from: "mlir/Dialects.md", to: "app/MLIR Dialects.md" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ path: "app/MLIR Dialects.md", updatedNotes: ["Inbox.md"], cards: 1, commit: "abc1234" });
    expect(await readFile(join(root, "Inbox.md"), "utf8")).toBe("See [[app/MLIR Dialects]].");
    expect((await cards.list())[0].notePath).toBe("app/MLIR Dialects.md");
    expect(commits).toEqual([
      { files: ["mlir/Dialects.md", "app/MLIR Dialects.md", "Inbox.md"], message: "Move mlir/Dialects.md -> app/MLIR Dialects.md" },
    ]);
  });

  it("POST /api/note/move refuses to overwrite", async () => {
    const res = await managed.inject({ method: "POST", url: "/api/note/move", payload: { from: "mlir/Dialects.md", to: "Inbox.md" } });
    expect(res.statusCode).toBe(409);
    expect(commits).toEqual([]);
  });

  it("DELETE /api/category trashes a category, forgets its order and commits", async () => {
    await settings.setCategoryOrder("", ["app", "mlir"]);
    const res = await managed.inject({ method: "DELETE", url: "/api/category?path=mlir" });
    expect(res.json()).toMatchObject({ path: "mlir", notes: 1, trashedTo: ".trash/mlir" });
    expect((await settings.get()).categoryOrder[""]).toEqual(["app"]);
    expect(commits[0]).toEqual({ files: ["mlir"], message: "Delete category mlir" });
  });

  it("PUT /api/category/order sets the order shown by GET /api/tree", async () => {
    const put = await managed.inject({ method: "PUT", url: "/api/category/order", payload: { parent: "", names: ["mlir", "app"] } });
    expect(put.statusCode).toBe(200);
    const tree = (await managed.inject({ method: "GET", url: "/api/tree" })).json();
    expect(tree.children.map((c: { name: string }) => c.name)).toEqual(["mlir", "app", "Inbox"]);
    expect((await managed.inject({ method: "PUT", url: "/api/category/order", payload: { parent: "", names: ["a", "a"] } })).statusCode).toBe(400);
  });
});

describe("review by category routes", () => {
  it("filters GET /api/review by category and lists category counts", async () => {
    await app.inject({ method: "POST", url: "/api/cards", payload: { notePath: "mlir/Dialects.md", cards: [{ front: "Q1", back: "A" }] } });
    await app.inject({ method: "POST", url: "/api/cards", payload: { notePath: "Inbox.md", cards: [{ front: "Q2", back: "A" }] } });
    const q = (await app.inject({ method: "GET", url: "/api/review?category=mlir" })).json();
    expect(q.cards.map((c: { front: string }) => c.front)).toEqual(["Q1"]);
    const cats = (await app.inject({ method: "GET", url: "/api/review/categories" })).json();
    expect(cats.map((c: { category: string; due: number }) => [c.category, c.due])).toEqual([
      ["", 2],
      ["mlir", 1],
    ]);
  });
});

describe("manifest and index page", () => {
  it("serves a manifest for the base path without authentication", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, basePath: "/kb", allowedEmail: "me@example.com" });
    try {
      const res = await a.inject({ method: "GET", url: "/kb/api/manifest.webmanifest" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("application/manifest+json");
      expect(res.json()).toMatchObject({ start_url: "/kb/", scope: "/kb/" });
    } finally {
      await a.close();
    }
  });

  it("rewrites icon links in the served index page when a public asset URL is set", async () => {
    const dist = await mkdtemp(join(tmpdir(), "ks-dist-"));
    await writeFile(join(dist, "index.html"), '<link rel="icon" href="icons/icon.svg" /><div id="root"></div>');
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, basePath: "/kb", staticDir: dist, publicAssetUrl: "https://example.com/a/" });
    try {
      for (const url of ["/kb/", "/kb/some/route"]) {
        const res = await a.inject({ method: "GET", url });
        expect(res.headers["content-type"]).toContain("text/html");
        expect(res.body).toContain('href="https://example.com/a/icon.svg"');
      }
    } finally {
      await a.close();
      await rm(dist, { recursive: true, force: true });
    }
  });
});

describe("token authentication", () => {
  const TOKEN = "correct-horse-battery-staple";
  let secured: FastifyInstance;
  beforeEach(() => {
    secured = buildApp({ vault: new Vault(root), runner: fakeRunner, authToken: TOKEN });
  });
  afterEach(async () => {
    await secured.close();
  });

  const cookieFrom = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]).split(";")[0];

  it("reports that sign-in is needed and blocks the API until then", async () => {
    expect((await secured.inject({ method: "GET", url: "/api/me" })).json()).toEqual({
      email: null,
      auth: "token",
      authenticated: false,
      logoutUrl: null,
    });
    expect((await secured.inject({ method: "GET", url: "/api/tree" })).statusCode).toBe(401);
    expect((await secured.inject({ method: "GET", url: "/api/manifest.webmanifest" })).statusCode).toBe(200);
  });

  it("rejects a wrong token", async () => {
    const res = await secured.inject({ method: "POST", url: "/api/login", payload: { token: "wrong-token-wrong-token" } });
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("signs in with the token, sets a safe session cookie, and signs out", async () => {
    const login = await secured.inject({ method: "POST", url: "/api/login", payload: { token: TOKEN } });
    expect(login.statusCode).toBe(200);
    const setCookie = String(login.headers["set-cookie"]);
    expect(setCookie).toMatch(/^ks_session=[0-9a-f]{64};/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).not.toContain(TOKEN);
    const cookie = cookieFrom(login);

    expect((await secured.inject({ method: "GET", url: "/api/tree", headers: { cookie } })).statusCode).toBe(200);
    expect((await secured.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json()).toMatchObject({ authenticated: true });

    const logout = await secured.inject({ method: "POST", url: "/api/logout", headers: { cookie } });
    expect(String(logout.headers["set-cookie"])).toMatch(/ks_session=;.*Max-Age=0/);
  });

  it("marks the cookie Secure behind HTTPS and accepts a bearer token for scripts", async () => {
    const login = await secured.inject({
      method: "POST",
      url: "/api/login",
      payload: { token: TOKEN },
      headers: { "x-forwarded-proto": "https" },
    });
    expect(String(login.headers["set-cookie"])).toContain("Secure");
    const res = await secured.inject({ method: "GET", url: "/api/tree", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.statusCode).toBe(200);
  });

  it("reports cf-access and no-auth modes as authenticated", async () => {
    expect((await app.inject({ method: "GET", url: "/api/me" })).json()).toEqual({ email: null, auth: "none", authenticated: true, logoutUrl: null });
  });
});

describe("AI providers", () => {
  const makeProvider = (id: string, name: string, available = true) => {
    const calls: { kind: string; model?: string }[] = [];
    const provider: AiProvider = {
      id,
      name,
      models: [
        { id: "", label: "Default" },
        { id: "fast", label: "Fast" },
      ],
      available: async () => available,
      runner: (model) => async (req, emit) => {
        calls.push({ kind: "run", model });
        emit({ type: "session", sessionId: `${id}-session` });
        emit({ type: "text", text: `${name} answers` });
        emit({ type: "done", sessionId: `${id}-session`, isError: false, changedFiles: [] });
        lastReq = req;
      },
      cardGenerator: (model) => async () => {
        calls.push({ kind: "cards", model });
        return [{ front: "Q", back: "A" }];
      },
    };
    return { provider, calls };
  };

  it("reports providers and runs the one chosen in settings with its model", async () => {
    const one = makeProvider("one", "One");
    const two = makeProvider("two", "Two", false);
    const settings = new SettingsStore(root);
    const a = buildApp({ vault: new Vault(root), providers: [one.provider, two.provider], settings, cards: new CardStore(root) });
    try {
      const info = (await a.inject({ method: "GET", url: "/api/assistant" })).json();
      expect(info).toEqual({
        provider: { id: "one", name: "One" },
        model: "",
        providers: [
          { id: "one", name: "One", available: true, models: [{ id: "", label: "Default" }, { id: "fast", label: "Fast" }] },
          { id: "two", name: "Two", available: false, models: [{ id: "", label: "Default" }, { id: "fast", label: "Fast" }] },
        ],
      });
      expect((await a.inject({ method: "PUT", url: "/api/settings", payload: { aiModel: "fast" } })).statusCode).toBe(200);
      const run = await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "hi" } });
      expect(run.body).toContain("One answers");
      expect(one.calls).toEqual([{ kind: "run", model: "fast" }]);
      await a.inject({ method: "POST", url: "/api/cards/generate", payload: { notePath: "mlir/Dialects.md" } });
      expect(one.calls[1]).toEqual({ kind: "cards", model: "fast" });
    } finally {
      await a.close();
    }
  });

  it("validates provider and model choices against the registry", async () => {
    const one = makeProvider("one", "One");
    const a = buildApp({ vault: new Vault(root), providers: [one.provider], settings: new SettingsStore(root) });
    try {
      expect((await a.inject({ method: "PUT", url: "/api/settings", payload: { aiProvider: "nope" } })).statusCode).toBe(400);
      expect((await a.inject({ method: "PUT", url: "/api/settings", payload: { aiModel: "unknown" } })).statusCode).toBe(400);
    } finally {
      await a.close();
    }
  });

  it("does not resume another provider's session", async () => {
    const one = makeProvider("one", "One");
    const two = makeProvider("two", "Two");
    const settings = new SettingsStore(root);
    const a = buildApp({ vault: new Vault(root), providers: [one.provider, two.provider], settings });
    try {
      await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "hi" } });
      await settings.update({ aiProvider: "two" });
      await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "again", sessionId: "one-session" } });
      expect(lastReq?.sessionId).toBeUndefined();
      await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "more", sessionId: "two-session" } });
      expect(lastReq?.sessionId).toBe("two-session");
    } finally {
      await a.close();
    }
  });
});

describe("attachment upload routes", () => {
  it("uploads a file into the vault, passes it to the assistant, and deletes it", async () => {
    const up = await app.inject({
      method: "POST",
      url: "/api/attachments?name=notes.txt",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("hello"),
    });
    expect(up.statusCode).toBe(200);
    expect(up.json()).toEqual({ path: "attachments/notes.txt", name: "notes.txt", size: 5 });
    expect(await readFile(join(root, "attachments", "notes.txt"), "utf8")).toBe("hello");

    await app.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "read it", attachments: ["attachments/notes.txt"] } });
    expect(lastReq?.attachments).toEqual(["attachments/notes.txt"]);

    expect((await app.inject({ method: "DELETE", url: "/api/attachments?path=attachments/notes.txt" })).statusCode).toBe(200);
  });

  it("rejects unknown attachments in assistant requests and unsupported uploads", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "x", attachments: ["Inbox.md"] } });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "x", attachments: ["attachments/nope.pdf"] } });
    expect(missing.statusCode).toBe(400);
    const exe = await app.inject({
      method: "POST",
      url: "/api/attachments?name=tool.exe",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("x"),
    });
    expect(exe.statusCode).toBe(400);
  });
});

describe("provider fallback", () => {
  it("uses the fallback provider's default model when the saved provider is unavailable", async () => {
    const calls: (string | undefined)[] = [];
    const only: AiProvider = {
      id: "one",
      name: "One",
      models: [{ id: "", label: "Default" }],
      available: async () => true,
      runner: (model) => async (_req, emit) => {
        calls.push(model);
        emit({ type: "done", isError: false, changedFiles: [] });
      },
      cardGenerator: () => async () => [],
    };
    const settings = new SettingsStore(root);
    await settings.update({ aiProvider: "gone", aiModel: "gone-model" });
    const a = buildApp({ vault: new Vault(root), providers: [only], settings });
    try {
      await a.inject({ method: "POST", url: "/api/assistant", payload: { mode: "ask", prompt: "hi" } });
      expect(calls).toEqual([""]);
      expect((await a.inject({ method: "GET", url: "/api/assistant" })).json()).toMatchObject({ provider: { id: "one" }, model: "" });
    } finally {
      await a.close();
    }
  });
});

describe("commit queue", () => {
  it("runs vault commits one at a time", async () => {
    let running = 0;
    let maxRunning = 0;
    const committed: string[] = [];
    const a = buildApp({
      vault: new Vault(root),
      runner: fakeRunner,
      commit: async (files) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 20));
        committed.push(files[0]);
        running--;
        return "abc";
      },
    });
    try {
      const upload = (name: string) =>
        a.inject({ method: "POST", url: `/api/attachments?name=${name}`, headers: { "content-type": "application/octet-stream" }, payload: Buffer.from(name) });
      await Promise.all([upload("a.txt"), upload("b.txt"), upload("c.txt")]);
      expect(maxRunning).toBe(1);
      expect(committed.sort()).toEqual(["attachments/a.txt", "attachments/b.txt", "attachments/c.txt"]);
    } finally {
      await a.close();
    }
  });
});

describe("history routes", () => {
  let repo: FastifyInstance;
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  beforeEach(async () => {
    sh("init", "-q");
    sh("config", "user.email", "test@example.com");
    sh("config", "user.name", "Test");
    sh("add", "-A");
    sh("commit", "-qm", "init");
    repo = buildApp({ vault: new Vault(root), runner: fakeRunner, commit: (files, message) => autoCommit(root, files, message) });
  });
  afterEach(async () => {
    await repo.close();
  });

  const save = (content: string) => repo.inject({ method: "PUT", url: "/api/note", payload: { path: "mlir/Dialects.md", content } });

  it("commits saves made in the app and lists them as versions", async () => {
    await save("Linalg v2");
    const h = (await repo.inject({ method: "GET", url: "/api/history?path=mlir/Dialects.md" })).json();
    expect(h.available).toBe(true);
    expect(h.versions.map((v: { subject: string }) => v.subject)).toEqual(["Edit mlir/Dialects.md", "init"]);
    const created = await repo.inject({ method: "POST", url: "/api/note", payload: { path: "New.md", content: "n" } });
    expect(created.statusCode).toBe(200);
    expect(sh("log", "-1", "--format=%s")).toBe("Create New.md");
    await repo.inject({ method: "DELETE", url: "/api/note?path=New.md" });
    expect(sh("log", "-1", "--format=%s")).toBe("Delete New.md");
  });

  it("shows a version, restores it, and undoes an assistant run", async () => {
    const first = sh("rev-parse", "HEAD");
    await save("Linalg v2");
    const v = (await repo.inject({ method: "GET", url: `/api/history/version?path=mlir/Dialects.md&hash=${first}` })).json();
    expect(v.content).toBe("Linalg");

    const restored = await repo.inject({ method: "POST", url: "/api/history/restore", payload: { path: "mlir/Dialects.md", hash: first } });
    expect(restored.statusCode).toBe(200);
    expect(await readFile(join(root, "mlir/Dialects.md"), "utf8")).toBe("Linalg");

    await writeFile(join(root, "mlir/Dialects.md"), "assistant text");
    const run = await autoCommit(root, ["mlir/Dialects.md"], "Claude expand: mlir/Dialects.md");
    const undo = await repo.inject({ method: "POST", url: "/api/history/undo", payload: { hash: run } });
    expect(undo.statusCode).toBe(200);
    expect(undo.json().files).toEqual(["mlir/Dialects.md"]);
    expect(await readFile(join(root, "mlir/Dialects.md"), "utf8")).toBe("Linalg");
  });

  it("refuses undo after later edits, and validates input", async () => {
    await writeFile(join(root, "mlir/Dialects.md"), "assistant text");
    const run = await autoCommit(root, ["mlir/Dialects.md"], "Claude expand: mlir/Dialects.md");
    await save("my later edit");
    expect((await repo.inject({ method: "POST", url: "/api/history/undo", payload: { hash: run } })).statusCode).toBe(409);
    expect((await repo.inject({ method: "GET", url: "/api/history?path=../x.md" })).statusCode).toBe(400);
  });
});

describe("chat routes", () => {
  const ID = "4f1c2b3a-0000-4000-8000-0000000000aa";
  let chats: FastifyInstance;
  beforeEach(() => {
    chats = buildApp({ vault: new Vault(root), runner: fakeRunner, chats: new ChatStore(root) });
  });
  afterEach(async () => {
    await chats.close();
  });

  it("saves, lists, loads and deletes chats", async () => {
    const turns = [{ role: "user", text: "hi" }, { role: "claude", parts: [{ kind: "text", text: "x".repeat(1_500_000) }] }];
    const put = await chats.inject({ method: "PUT", url: `/api/chats/${ID}`, payload: { title: "Hello", sessionId: "s1", provider: "claude", turns } });
    expect(put.statusCode).toBe(200);
    const list = (await chats.inject({ method: "GET", url: "/api/chats" })).json();
    expect(list).toMatchObject([{ id: ID, title: "Hello", turns: 2 }]);
    expect((await chats.inject({ method: "GET", url: `/api/chats/${ID}` })).json()).toMatchObject({ sessionId: "s1", turns });
    expect((await chats.inject({ method: "DELETE", url: `/api/chats/${ID}` })).statusCode).toBe(200);
    expect((await chats.inject({ method: "GET", url: `/api/chats/${ID}` })).statusCode).toBe(404);
  });

  it("rejects bad ids", async () => {
    expect((await chats.inject({ method: "PUT", url: "/api/chats/nope", payload: { title: "x", turns: [] } })).statusCode).toBe(400);
  });
});

describe("share target", () => {
  const boundary = "----ksboundary";
  const multipart = (parts: { name: string; value: string; filename?: string; type?: string }[]) =>
    parts
      .map(
        (p) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ""}\r\n` +
          (p.type ? `Content-Type: ${p.type}\r\n` : "") +
          `\r\n${p.value}\r\n`,
      )
      .join("") + `--${boundary}--\r\n`;
  const share = (a: FastifyInstance, body: string, headers: Record<string, string> = {}) =>
    a.inject({ method: "POST", url: "/kb/share", headers: { "content-type": `multipart/form-data; boundary=${boundary}`, ...headers }, payload: body });

  it("saves shared files, redirects into the app, and hands the share over once", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, basePath: "/kb" });
    try {
      const res = await share(
        a,
        multipart([
          { name: "title", value: "A page" },
          { name: "text", value: "Worth keeping" },
          { name: "url", value: "https://example.com/post" },
          { name: "files", value: "shared text", filename: "clip.txt", type: "text/plain" },
        ]),
      );
      expect(res.statusCode).toBe(303);
      const token = new URL(String(res.headers.location), "http://x").searchParams.get("share")!;
      expect(String(res.headers.location)).toMatch(/^\/kb\/\?share=/);
      const got = (await a.inject({ method: "GET", url: `/kb/api/share/${token}` })).json();
      expect(got).toEqual({ title: "A page", text: "Worth keeping", url: "https://example.com/post", attachments: ["attachments/clip.txt"] });
      expect(await readFile(join(root, "attachments", "clip.txt"), "utf8")).toBe("shared text");
      expect((await a.inject({ method: "GET", url: `/kb/api/share/${token}` })).statusCode).toBe(404);
    } finally {
      await a.close();
    }
  });

  it("skips unsupported files and requires sign-in with token auth", async () => {
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, basePath: "/kb", authToken: "correct-horse-battery-staple" });
    try {
      const denied = await share(a, multipart([{ name: "text", value: "x" }]));
      expect(denied.statusCode).toBe(303);
      expect(String(denied.headers.location)).toBe("/kb/");
      const ok = await share(a, multipart([{ name: "text", value: "x" }, { name: "files", value: "x", filename: "run.sh", type: "text/x-sh" }]), {
        authorization: "Bearer correct-horse-battery-staple",
      });
      const token = new URL(String(ok.headers.location), "http://x").searchParams.get("share")!;
      const got = (await a.inject({ method: "GET", url: `/kb/api/share/${token}`, headers: { authorization: "Bearer correct-horse-battery-staple" } })).json();
      expect(got).toMatchObject({ text: "x", attachments: [], skipped: ["run.sh"] });
    } finally {
      await a.close();
    }
  });
});

describe("push routes", () => {
  it("gives the public key, adds and removes devices, and sends a test", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ks-push-app-"));
    const sent: string[] = [];
    const push = new PushStore(dir, { subject: "mailto:a@example.com", sender: async (s) => void sent.push(s.endpoint) });
    const a = buildApp({ vault: new Vault(root), runner: fakeRunner, push });
    try {
      const info = (await a.inject({ method: "GET", url: "/api/push" })).json();
      expect(info).toMatchObject({ devices: 0 });
      expect(info.publicKey).toMatch(/^[A-Za-z0-9_-]+$/);
      const sub = { endpoint: "https://push.example.com/1", keys: { p256dh: "k", auth: "a" } };
      expect((await a.inject({ method: "POST", url: "/api/push/subscribe", payload: sub })).json()).toEqual({ devices: 1 });
      expect((await a.inject({ method: "POST", url: "/api/push/test" })).json()).toEqual({ sent: 1, removed: 0 });
      expect(sent).toEqual([sub.endpoint]);
      const off = await a.inject({ method: "POST", url: "/api/push/unsubscribe", payload: { endpoint: sub.endpoint } });
      expect(off.json()).toEqual({ devices: 0 });
      expect((await a.inject({ method: "POST", url: "/api/push/subscribe", payload: { endpoint: "nope" } })).statusCode).toBe(400);
    } finally {
      await a.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports reminders as unavailable without a push store", async () => {
    expect((await app.inject({ method: "GET", url: "/api/push" })).statusCode).toBe(404);
  });
});
