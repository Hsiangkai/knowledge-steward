import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import { existsSync } from "node:fs";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_TYPES, Vault, VaultError } from "./vault.ts";
import type { AssistantRequest, AssistantRunner, Mode } from "./assistant.ts";
import type { AiProvider } from "./providers.ts";
import { hasHistory, noteHistory, restoreVersion, undoCommit, versionAt } from "./history.ts";
import type { ChatStore } from "./chats.ts";
import type { PushStore, Subscription } from "./push.ts";
import type { ChangeSource } from "./watcher.ts";
import type { CardStore, Grade } from "./cards.ts";
import type { CardGenerator } from "./cardgen.ts";
import { applyCategoryOrder, type SettingsStore } from "./settings.ts";
import { buildManifest, rewriteIndexHtml } from "./assets.ts";

const MODES: Mode[] = ["ask", "create", "expand"];

const logWarning = (msg: string) => console.warn(`knowledge-steward: ${msg}`);

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 5;

const SESSION_COOKIE = "ks_session";
const SESSION_MAX_AGE = 30 * 24 * 3600;

const ACCESS_EMAIL_HEADER = "cf-access-authenticated-user-email";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export function buildApp(opts: {
  vault: Vault;
  /** A fixed assistant runner (tests); otherwise the provider chosen in settings is used. */
  runner?: AssistantRunner;
  /** Available AI providers; the first is the default. */
  providers?: AiProvider[];
  /** Wraps every provider runner (e.g. auto-commit of the assistant's vault changes). */
  wrapRunner?: (runner: AssistantRunner, provider: AiProvider) => AssistantRunner;
  watcher?: ChangeSource;
  cards?: CardStore;
  generateCards?: CardGenerator;
  settings?: SettingsStore;
  chats?: ChatStore;
  /** Review reminders (Web Push); absent when not configured. */
  push?: PushStore;
  /** Records vault changes made from the UI (e.g. git commit); returns a commit id or null. */
  commit?: (files: string[], message: string) => Promise<string | null>;
  staticDir?: string;
  /** Public URL for icons and the manifest (see rewriteIndexHtml); null to serve them from the app. */
  publicAssetUrl?: string | null;
  /** URL prefix the app is served under, e.g. "/knowledge" (default: root). */
  basePath?: string;
  /** When set, every request must carry this Cloudflare Access email (defence in depth). */
  allowedEmail?: string;
  /** When set, API requests need a session from POST /api/login (or a Bearer header) with this token. */
  authToken?: string;
  /** Interval for SSE comment pings during Claude runs, so proxies don't drop idle streams. */
  keepAliveMs?: number;
}): FastifyInstance {
  const { vault } = opts;
  const providers = opts.providers ?? [];

  /** The provider and model to use now: from settings, falling back to the first provider. */
  const activeProvider = async () => {
    const s = await opts.settings?.get();
    const saved = providers.find((p) => p.id === s?.aiProvider);
    const provider = saved ?? providers[0];
    // A model only applies to the provider it was chosen for; otherwise use the provider's default.
    const model = saved && provider?.models.some((m) => m.id === s?.aiModel) ? (s?.aiModel ?? "") : "";
    return { provider, model };
  };
  /** Which provider started each conversation, so one CLI never resumes another's session. */
  const sessionProvider = new Map<string, string>();
  const base = (opts.basePath ?? "").replace(/\/+$/, "");
  const allowedEmail = opts.allowedEmail?.trim().toLowerCase();
  const keepAliveMs = opts.keepAliveMs ?? 20_000;
  const app = Fastify();

  // Raw file uploads (POST /api/attachments) arrive as application/octet-stream.
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  // Shared content from the system Share menu arrives as multipart/form-data (see POST /share).
  app.register(fastifyMultipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_ATTACHMENTS, fields: 10 } });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof VaultError) return reply.status(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    reply.status(status).send({ error: (err as Error).message });
  });

  // Readable without a login: browsers fetch the manifest without credentials, and the sign-in flow.
  const PUBLIC_PATHS = new Set([`${base}/api/manifest.webmanifest`]);
  const SIGN_IN_PATHS = new Set([`${base}/api/me`, `${base}/api/login`, `${base}/api/logout`]);

  // Token auth: the session cookie holds a hash of the token, never the token itself.
  const token = opts.authToken;
  const sessionValue = token ? createHash("sha256").update(`knowledge-steward:${token}`).digest("hex") : "";
  const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const cookieOf = (req: FastifyRequest, name: string) =>
    (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim().split("="))
      .find(([k]) => k === name)?.[1] ?? "";
  const signedIn = (req: FastifyRequest) => {
    if (!token) return true;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    return (bearer !== undefined && sameSecret(bearer, token)) || sameSecret(cookieOf(req, SESSION_COOKIE), sessionValue);
  };
  const sessionCookie = (req: FastifyRequest, value: string, maxAge: number) =>
    [
      `${SESSION_COOKIE}=${value}`,
      `Path=${base || "/"}`,
      `Max-Age=${maxAge}`,
      "HttpOnly",
      "SameSite=Strict",
      ...(req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" ? ["Secure"] : []),
    ].join("; ");

  if (token) {
    app.addHook("onRequest", async (req, reply) => {
      const path = req.url.split("?")[0];
      if (!path.startsWith(`${base}/api/`) || PUBLIC_PATHS.has(path) || SIGN_IN_PATHS.has(path)) return;
      if (!signedIn(req)) return reply.status(401).send({ error: "Sign in required" });
    });
  }

  if (allowedEmail) {
    app.addHook("onRequest", async (req, reply) => {
      if (PUBLIC_PATHS.has(req.url.split("?")[0])) return;
      const email = String(req.headers[ACCESS_EMAIL_HEADER] ?? "").trim().toLowerCase();
      if (email !== allowedEmail) return reply.status(403).send({ error: "Forbidden" });
    });
  }

  app.register(async (r) => routes(r), { prefix: base });

  app.get(`${base}/api/manifest.webmanifest`, (_req, reply) =>
    reply
      .type("application/manifest+json")
      .send(buildManifest({ startUrl: `${base}/`, iconBase: "../icons/", shareAction: "../share" })),
  );

  if (opts.staticDir && existsSync(opts.staticDir)) {
    const indexHtml = rewriteIndexHtml(readFileSync(`${opts.staticDir}/index.html`, "utf8"), opts.publicAssetUrl ?? null);
    const sendIndex = (_req: FastifyRequest, reply: FastifyReply) => reply.type("text/html; charset=utf-8").send(indexHtml);
    app.register(fastifyStatic, { root: opts.staticDir, prefix: `${base}/`, index: false });
    app.get(`${base}/`, sendIndex);
    if (base) app.get(base, (_req, reply) => reply.redirect(`${base}/`, 301));
    // SPA fallback for app routes; unknown API paths stay 404.
    app.setNotFoundHandler((req, reply) => {
      const url = req.url.split("?")[0];
      if (url.startsWith(`${base}/`) && !url.startsWith(`${base}/api/`)) return sendIndex(req, reply);
      reply.status(404).send({ error: "Not found" });
    });
  }

  return app;

  function routes(app: FastifyInstance) {
    app.get("/api/tree", async () => {
      const tree = await vault.tree();
      return opts.settings ? applyCategoryOrder(tree, (await opts.settings.get()).categoryOrder) : tree;
    });

    app.get("/api/me", (req) => ({
      email: allowedEmail ? String(req.headers[ACCESS_EMAIL_HEADER] ?? "") || null : null,
      auth: allowedEmail ? "cf-access" : token ? "token" : "none",
      authenticated: signedIn(req),
      // Cloudflare Access ends the app session at this path on the app's own hostname.
      logoutUrl: allowedEmail ? "/cdn-cgi/access/logout" : null,
    }));

    app.post<{ Body: { token?: string } }>("/api/login", async (req, reply) => {
      if (!token) return reply.status(404).send({ error: "Sign-in is not enabled" });
      if (!sameSecret(String(req.body?.token ?? ""), token)) return reply.status(401).send({ error: "Wrong token" });
      return reply.header("Set-Cookie", sessionCookie(req, sessionValue, SESSION_MAX_AGE)).send({ authenticated: true });
    });

    app.post("/api/logout", (req, reply) =>
      reply.header("Set-Cookie", sessionCookie(req, "", 0)).send({ authenticated: false }),
    );

    app.get<{ Querystring: { path: string } }>("/api/note", async (req) => ({
      path: req.query.path,
      content: await vault.readNote(req.query.path ?? ""),
    }));

    app.put<{ Body: { path: string; content: string } }>("/api/note", async (req) => {
      const path = await vault.writeNote(req.body?.path ?? "", req.body?.content ?? "");
      await tryCommit([path], `Edit ${path}`);
      return { path };
    });

    app.post<{ Body: { path: string; content: string } }>("/api/note", async (req) => {
      const path = await vault.createNote(req.body?.path ?? "", req.body?.content ?? "");
      await tryCommit([path], `Create ${path}`);
      return { path };
    });

    app.delete<{ Querystring: { path: string } }>("/api/note", async (req) => {
      const trashedTo = await vault.trashNote(req.query.path ?? "");
      const path = vault.notePath(req.query.path ?? "");
      await tryCommit([path], `Delete ${path}`);
      return { path: req.query.path, trashedTo };
    });

    // Note history (from the vault's git repository).
    app.get<{ Querystring: { path?: string } }>("/api/history", async (req) => {
      const path = vault.notePath(req.query.path ?? "");
      return { available: await hasHistory(vault.root), versions: await noteHistory(vault.root, path) };
    });

    app.get<{ Querystring: { path?: string; hash?: string } }>("/api/history/version", (req) =>
      versionAt(vault.root, vault.notePath(req.query.path ?? ""), req.query.hash ?? ""),
    );

    app.post<{ Body: { path?: string; hash?: string } }>("/api/history/restore", async (req) => ({
      commit: await restoreVersion(vault.root, vault.notePath(req.body?.path ?? ""), req.body?.hash ?? ""),
    }));

    app.post<{ Body: { hash?: string } }>("/api/history/undo", (req) => undoCommit(vault.root, req.body?.hash ?? ""));

    let commitQueue: Promise<unknown> = Promise.resolve();
    const tryCommit = async (files: string[], message: string) => {
      // One vault commit at a time (e.g. several uploads at once).
      const run = commitQueue.then(() => opts.commit?.(files, message));
      commitQueue = run.catch(() => undefined);
      try {
        return (await run) ?? null;
      } catch (e) {
        logWarning(`commit failed: ${(e as Error).message}`);
        return null;
      }
    };

    app.post<{ Body: { from: string; to: string } }>("/api/category/move", async (req) => {
      const { from = "", to = "" } = req.body ?? {};
      const moved = await vault.moveFolder(from, to);
      const cardCount = (await opts.cards?.moveNotes(from, moved.path)) ?? 0;
      await opts.settings?.moveCategory(from, moved.path);
      const outside = moved.updatedNotes.filter((n) => !n.startsWith(`${moved.path}/`));
      const commit = await tryCommit([from, moved.path, ...outside], `Move category ${from} -> ${moved.path}`);
      return { ...moved, cards: cardCount, commit };
    });

    app.post<{ Body: { from: string; to: string } }>("/api/note/move", async (req) => {
      const { from = "", to = "" } = req.body ?? {};
      const moved = await vault.moveNote(from, to);
      const cardCount = (await opts.cards?.moveNote(from, moved.path)) ?? 0;
      const commit = await tryCommit([from, moved.path, ...moved.updatedNotes.filter((n) => n !== moved.path)], `Move ${from} -> ${moved.path}`);
      return { ...moved, cards: cardCount, commit };
    });

    app.delete<{ Querystring: { path: string } }>("/api/category", async (req) => {
      const result = await vault.deleteFolder(req.query.path ?? "");
      await opts.settings?.removeCategory(result.path);
      const commit = await tryCommit([result.path], `Delete category ${result.path}`);
      return { ...result, commit };
    });

    app.put<{ Body: { parent: string; names: string[] } }>("/api/category/order", async (req, reply) => {
      if (!opts.settings) return reply.status(404).send({ error: "Settings are not available" });
      const { categoryOrder } = await opts.settings.setCategoryOrder(req.body?.parent ?? "", req.body?.names);
      return { categoryOrder };
    });

    app.post<{ Body: { path: string } }>("/api/category", async (req) => ({
      path: await vault.createCategory(req.body?.path ?? ""),
    }));

    app.get<{ Querystring: { path: string } }>("/api/backlinks", (req) => vault.backlinks(req.query.path ?? ""));

    app.get("/api/tags", () => vault.tags());

    app.get<{ Querystring: { tag: string } }>("/api/tags/notes", (req) => vault.notesWithTag(req.query.tag ?? ""));

    app.get("/api/stats/notes", () => vault.stats());

    app.get("/api/graph", () => vault.graph());

    // Share target: the installed app receives text, links and files from the system Share menu,
    // saves the files as attachments, and hands everything to the assistant composer once.
    const shares = new Map<string, { at: number; data: Record<string, unknown> }>();
    app.post("/share", async (req, reply) => {
      if (token && !signedIn(req)) return reply.redirect(`${base}/`, 303);
      const fields: Record<string, string> = {};
      const attachments: string[] = [];
      const skipped: string[] = [];
      for await (const part of req.parts()) {
        if (part.type === "field") {
          if (["title", "text", "url"].includes(part.fieldname)) fields[part.fieldname] = String(part.value ?? "").slice(0, 10_000);
          continue;
        }
        const data = await part.toBuffer();
        try {
          attachments.push(await vault.saveAttachment(part.filename, data));
        } catch (e) {
          if (!(e instanceof VaultError)) throw e;
          skipped.push(part.filename);
        }
      }
      if (attachments.length) await tryCommit(attachments, `Add shared ${attachments.length === 1 ? "file" : "files"}`);
      const now = Date.now();
      for (const [k, v] of shares) if (now - v.at > 10 * 60_000) shares.delete(k);
      const id = randomUUID();
      shares.set(id, { at: now, data: { ...fields, attachments, ...(skipped.length ? { skipped } : {}) } });
      return reply.redirect(`${base}/?share=${id}`, 303);
    });

    app.get<{ Params: { id: string } }>("/api/share/:id", (req, reply) => {
      const entry = shares.get(req.params.id);
      if (!entry) return reply.status(404).send({ error: "This share has expired" });
      shares.delete(req.params.id);
      return entry.data;
    });

    const push = opts.push;
    if (push) {
      app.get("/api/push", async () => ({ publicKey: await push.publicKey(), devices: await push.devices() }));
      app.post<{ Body: Subscription }>("/api/push/subscribe", async (req) => ({ devices: await push.subscribe(req.body) }));
      app.post<{ Body: { endpoint: string } }>("/api/push/unsubscribe", async (req) => ({
        devices: await push.unsubscribe(String(req.body?.endpoint ?? "")),
      }));
      app.post("/api/push/test", () =>
        push.send({ title: "Knowledge Steward", body: "Review reminders are on for this device.", url: `${base}/` }),
      );
    }

    const chats = opts.chats;
    if (chats) {
      app.get("/api/chats", () => chats.list());
      app.get<{ Params: { id: string } }>("/api/chats/:id", (req) => chats.get(req.params.id));
      app.put<{ Params: { id: string }; Body: { title: string; provider?: string; sessionId?: string; turns: unknown[] } }>(
        "/api/chats/:id",
        { bodyLimit: 3 * 1024 * 1024 },
        (req) => chats.save(req.params.id, req.body ?? ({} as never)),
      );
      app.delete<{ Params: { id: string } }>("/api/chats/:id", async (req) => {
        await chats.remove(req.params.id);
        return { id: req.params.id };
      });
    }

    app.post<{ Querystring: { name?: string }; Body: Buffer }>("/api/attachments", async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.status(400).send({ error: "Send the file as application/octet-stream" });
      const path = await vault.saveAttachment(req.query.name ?? "", req.body);
      await tryCommit([path], `Add attachment ${path}`);
      return { path, name: path.split("/").pop(), size: req.body.length };
    });

    app.delete<{ Querystring: { path?: string } }>("/api/attachments", async (req) => {
      const path = req.query.path ?? "";
      await vault.removeAttachment(path);
      await tryCommit([path], `Remove attachment ${path}`);
      return { path };
    });

    const settings = opts.settings;
    if (settings) {
      app.get("/api/settings", () => settings.get());
      app.put<{ Body: Record<string, unknown> }>("/api/settings", async (req, reply) => {
        const patch = req.body ?? {};
        if (providers.length && ("aiProvider" in patch || "aiModel" in patch)) {
          const current = await settings.get();
          const provider =
            patch.aiProvider !== undefined
              ? providers.find((p) => p.id === patch.aiProvider)
              : (providers.find((p) => p.id === current.aiProvider) ?? providers[0]);
          if (!provider) return reply.status(400).send({ error: `Unknown AI provider: ${String(patch.aiProvider)}` });
          patch.aiProvider = provider.id;
          const model = String(patch.aiModel ?? (patch.aiProvider ? "" : current.aiModel));
          if (!provider.models.some((m) => m.id === model)) return reply.status(400).send({ error: `Unknown model for ${provider.name}: ${model}` });
          patch.aiModel = model;
        }
        return settings.update(patch);
      });
    }

    app.get<{ Querystring: { target?: string; from?: string } }>("/api/attachment", async (req, reply) => {
      const path = await vault.resolveAttachment(req.query.target ?? "", req.query.from ?? "");
      if (!path) return reply.status(404).send({ error: "Image not found" });
      return reply
        .type(IMAGE_TYPES[path.split(".").pop()!.toLowerCase()])
        .header("Cache-Control", "private, max-age=300")
        .header("X-Content-Type-Options", "nosniff")
        // SVGs can carry scripts; never let one run if opened directly.
        .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:")
        .send(createReadStream(join(vault.root, path)));
    });

    app.get<{ Querystring: { q: string } }>("/api/search", (req) => vault.search(req.query.q ?? ""));

    app.get<{ Querystring: { target: string } }>("/api/resolve", async (req) => ({
      path: await vault.resolveLink(req.query.target ?? ""),
    }));

    app.get("/api/events", (req, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, SSE_HEADERS);
      reply.raw.write(": connected\n\n");
      const off = opts.watcher?.subscribe((paths) =>
        reply.raw.write(`data: ${JSON.stringify({ type: "vault-change", paths })}\n\n`),
      );
      const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
      req.raw.socket.on("close", () => {
        clearInterval(ping);
        off?.();
      });
    });

    const cards = opts.cards;
    if (cards) {
      app.get<{ Querystring: { note?: string } }>("/api/cards", (req) => cards.list(req.query.note || undefined));

      app.post<{ Body: { notePath: string; cards: { front: string; back: string }[] } }>("/api/cards", async (req, reply) => {
        if (!Array.isArray(req.body?.cards)) return reply.status(400).send({ error: "cards must be an array" });
        return cards.add(req.body.notePath ?? "", req.body.cards);
      });

      app.delete<{ Params: { id: string } }>("/api/cards/:id", async (req) => {
        await cards.remove(req.params.id);
        return { id: req.params.id };
      });

      app.post<{ Params: { id: string }; Body: { grade: Grade } }>("/api/cards/:id/review", (req) =>
        cards.review(req.params.id, Number(req.body?.grade) as Grade),
      );

      app.get<{ Querystring: { days?: string } }>("/api/stats/review", (req) =>
        cards.stats(Math.min(365, Math.max(1, Number(req.query.days) || 30))),
      );

      app.get<{ Querystring: { limit?: string; category?: string } }>("/api/review", async (req) =>
        cards.queue(Number(req.query.limit) || undefined, await opts.settings?.get(), req.query.category ?? ""),
      );

      app.get("/api/review/categories", async () => cards.categoryCounts(await opts.settings?.get()));

      const generator = async () => {
        if (opts.generateCards) return opts.generateCards;
        const { provider, model } = await activeProvider();
        return provider?.cardGenerator(model);
      };
      if (opts.generateCards || providers.length) {
        app.post<{ Body: { notePath: string } }>("/api/cards/generate", async (req, reply) => {
          const notePath = req.body?.notePath ?? "";
          const content = await vault.readNote(notePath);
          const existing = (await cards.list(notePath)).map((c) => c.front);
          const abort = new AbortController();
          req.raw.socket.once("close", () => abort.abort());
          try {
            const generate = (await generator())!;
            return { cards: await generate({ notePath, content, existing }, abort.signal) };
          } catch (e) {
            return reply.status(502).send({ error: (e as Error).message });
          }
        });
      }
    }

    app.get("/api/assistant", async () => {
      const { provider, model } = await activeProvider();
      return {
        provider: provider ? { id: provider.id, name: provider.name } : null,
        model,
        providers: await Promise.all(
          providers.map(async (p) => ({ id: p.id, name: p.name, available: await p.available(), models: p.models })),
        ),
      };
    });

    app.post<{ Body: AssistantRequest }>("/api/assistant", async (req, reply) => {
      const b = req.body ?? ({} as AssistantRequest);
      if (!MODES.includes(b.mode) || typeof b.prompt !== "string") {
        return reply.status(400).send({ error: "mode must be ask|create|expand and prompt a string" });
      }
      if (b.mode === "expand" && !b.notePath) {
        return reply.status(400).send({ error: "expand requires notePath" });
      }
      if (b.mode !== "expand" && !b.prompt.trim()) {
        return reply.status(400).send({ error: "prompt is required" });
      }
      const request: AssistantRequest = { mode: b.mode, prompt: b.prompt };
      if (b.notePath) request.notePath = b.notePath;
      if (b.category) request.category = b.category;
      if (b.sessionId) request.sessionId = b.sessionId;
    if (b.attachments !== undefined) {
      const list = b.attachments;
      if (!Array.isArray(list) || list.length > MAX_ATTACHMENTS) {
        return reply.status(400).send({ error: `attachments must be a list of at most ${MAX_ATTACHMENTS} files` });
      }
      for (const path of list) {
        if (typeof path !== "string" || !(await vault.isAttachment(path))) {
          return reply.status(400).send({ error: `Not an uploaded attachment: ${String(path)}` });
        }
      }
      if (list.length) request.attachments = list;
    }

      const abort = new AbortController();
      reply.raw.on("close", () => {
        if (!reply.raw.writableFinished) abort.abort();
      });
      reply.hijack();
      reply.raw.writeHead(200, SSE_HEADERS);
      const ping = setInterval(() => reply.raw.write(": ping\n\n"), keepAliveMs);
      try {
        let runner = opts.runner;
        let providerId = "fixed";
        if (!runner) {
          const { provider, model } = await activeProvider();
          if (!provider) throw new Error("No AI provider is configured");
          providerId = provider.id;
          runner = opts.wrapRunner ? opts.wrapRunner(provider.runner(model), provider) : provider.runner(model);
        }
        // A session started by another provider can't be resumed: start a new conversation instead.
        const owner = request.sessionId ? sessionProvider.get(request.sessionId) : undefined;
        if (owner && owner !== providerId) delete request.sessionId;
        await runner(
          request,
          (e) => {
            if (e.type === "session") sessionProvider.set(e.sessionId, providerId);
            reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
          },
          abort.signal,
        );
      } finally {
        clearInterval(ping);
        reply.raw.end();
      }
    });
  }
}
