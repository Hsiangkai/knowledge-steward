# Knowledge Steward

**A web app for your Obsidian vault, with an AI assistant built in.** Browse and search your notes from
any browser (including your phone), ask questions about them, let the assistant write or expand notes,
and turn notes into flashcards you review with spaced repetition. Your vault stays plain Markdown, so
it keeps working in Obsidian.

![A note with a diagram, and the assistant answering a question about the vault](docs/screenshots/note-and-assistant.png)

| Graph of notes and links | Spaced-repetition review | Phone layout |
|---|---|---|
| ![Graph view](docs/screenshots/graph.png) | ![Review page](docs/screenshots/review.png) | ![Phone home screen](docs/screenshots/phone-home.png) |

## Features

**Read and organize**
- Category tree (folders), full-text search, notes rendered with `[[wikilinks]]`, tags (frontmatter and
  inline, nested like Obsidian), callouts, Mermaid diagrams, and vault images (`![[pic.png|300]]`);
  click an image or diagram to enlarge it. ASCII diagrams that also have a graph version are hidden.
- Backlinks ("Linked mentions"), a Tags page, a force-directed **Graph** with local graphs per note, and
  **Stats** for notes and reviews.
- Create, edit and delete notes; manage categories (rename, move, reorder, delete) with links,
  flashcards and order kept in step. Deleted items go to the vault's `.trash/`.
- Live reload: edits made in Obsidian show up immediately.
- Responsive UI: three panes on desktop, a tab bar on phones; light and dark themes; installable as a
  home-screen app.

**AI assistant** (the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI or the [Grok](https://x.ai) CLI)
- **Ask** questions about your notes (it searches and cites them, and can read web pages), **create**
  notes, or **expand** the open note. Save any answer as a new note, or **add it to the note you asked about** (it is worked into the note as an expand run, with Undo).
- **Share to Knowledge Steward** (Android): once the app is installed to the home screen, it appears in
  the system Share menu. A shared page, text, photo or PDF opens the assistant with "Make a note from
  this…" pre-filled and the files attached. (iOS Safari doesn't support sharing into web apps.)
- **Chats are saved** in the vault (`.steward/chats/`): the open chat survives reloads, and **Chats** lists
  earlier conversations to reopen (continuing the same AI session) or delete.
- **Attach files** to a message (paperclip, drag and drop, or paste): images, PDFs and text files, up
  to 5 per message and 20 MB each. They are stored in the vault's `attachments/` folder, so the
  assistant can read them and embed images in notes (`![[photo.png]]`).
- Every run that changes notes is committed to the vault's git repository (only the files it wrote),
  and the chat offers **Undo** for it. Undo refuses if you edited those files since, so later edits
  are never lost.
- **Review reminders**: pick a time in Settings and turn reminders on for each device; a notification
  arrives once a day when cards are due and opens the review. Works in desktop browsers and on Android;
  on iPhone and iPad, add the app to the Home Screen first. Push keys and devices are kept in
  `PUSH_DIR` (default `~/.config/knowledge-steward/push`), outside the vault.
- **Every note has its own address** (`?note=<path>`): links between notes open in place, or in a new tab
  with Cmd/Ctrl-click (links to other websites always open in a new tab); Back and Forward move between notes, and a note can be bookmarked or shared.
- **Export** a note as PDF (through the browser's print dialog: choose "Save as PDF"), a self-contained
  HTML page (images and diagrams embedded), the original Markdown, or plain text.
- **Rename / move** a note from its page: links in other notes, its flashcards and its history follow.
- **History** on each note lists its versions (yours and the assistant's, following renames), shows
  what each one changed, and restores any of them. Notes saved, created or deleted in the app are
  committed too.
- It has file tools and web access only (no shell) and is confined to the vault. See [SECURITY.md](SECURITY.md).
- Choose the provider and model in **Settings**: Claude (default, Opus, Sonnet or Haiku) or Grok
  (default, 4.7 or 4.6). A CLI that is not installed shows as unavailable. Providers are pluggable
  (`server/providers.ts`); each one is confined to the vault.
- **Grok** runs in the Grok CLI's `strict` OS sandbox (reads and writes limited to the vault) with its
  Claude/Codex/Cursor configuration imports switched off. It is listed by default. Run `npm run check:grok`
  in a normal terminal to verify on your machine that Grok can write in a throwaway vault but not read
  next to it. Set `GROK_ENABLED=0` to hide it.

**Review**
- **Generate cards** from a note, check the drafts, then review them with the FSRS algorithm
  (`ts-fsrs`): Again / Hard / Good / Easy, keyboard shortcuts, review by category, and daily limits
  in **Settings**.

Cards, review history and settings live in `<vault>/.steward/` (hidden from Obsidian).

## Quick start

Requirements: **Node.js 22.12+** and a logged-in assistant CLI: Claude Code (`claude`, then `/login`) or
Grok (`grok`). The assistant and flashcard generation need one of them; browsing works without either.

```sh
git clone https://github.com/Hsiangkai/knowledge-steward.git && cd knowledge-steward
npm install
echo "VAULT_PATH=examples/vault" > .env.local   # try the bundled demo vault first
npm run dev                                     # http://127.0.0.1:5173
```

Then point `VAULT_PATH` in `.env.local` at your own Obsidian vault. For automatic commits of the
assistant's changes, make the vault a git repository (`git init` inside it).

If the assistant replies with an authentication error when you start the app from inside Claude Code,
the server inherited that session's token; start it with `env -u CLAUDE_CODE_OAUTH_TOKEN npm run dev`.

To run a single production server: `npm run build`, then `NODE_ENV=production npm start`
(http://127.0.0.1:3141). See [Deployment](#deployment) for running it as a service or on a server.

## Configuration

Settings come from the environment or from `.env` files in the project root, highest priority first:
the real environment, `.env.<mode>.local`, `.env.<mode>`, `.env.local`, `.env` (mode is `development`,
or `production` when `NODE_ENV=production`). Copy `.env.example` to `.env.local` and fill it in;
`.env*.local` files are git-ignored, so personal values stay out of the repository. `VAULT_PATH` is
required, and the server exits with a clear message when a setting is missing or invalid.

| Variable       | Default        | Description                                  |
|----------------|----------------|----------------------------------------------|
| `VAULT_PATH`   | (required)     | Obsidian vault directory                     |
| `PORT`         | `3141`         | API / server port                            |
| `HOST`         | `127.0.0.1`    | Bind address. A non-local address (e.g. `0.0.0.0`) requires `AUTH` |
| `AUTH`         | `none`         | `none` (local only), `token`, or `cf-access` (default when `ALLOWED_EMAIL` is set) |
| `AUTH_TOKEN` / `AUTH_TOKEN_FILE` | unset | `AUTH=token`: the access token (16+ characters) or a file containing it; users sign in with it once per browser |
| `CLAUDE_BIN`   | `claude`       | Path to the Claude CLI                       |
| `CLAUDE_MODEL` | CLI default    | Model alias passed via `--model`             |
| `CLAUDE_WEB`   | `1`            | Set to `0` to remove Claude's web access (`WebFetch`, `WebSearch`) |
| `CLAUDE_TOKEN_FILE` | unset     | File holding a token from `claude setup-token`; passed to the CLI as `CLAUDE_CODE_OAUTH_TOKEN` (needed under launchd) |
| `BASE_PATH`    | unset          | URL prefix, e.g. `/knowledge`; also set it when running `npm run build` |
| `API_TARGET`   | `http://127.0.0.1:3141` | Dev only: API server the Vite dev proxy forwards `/api` to |
| `ALLOWED_EMAIL` (`AUTH=cf-access`) | unset          | Require this `Cf-Access-Authenticated-User-Email` on every request (behind Cloudflare Access) |
| `PUBLIC_ASSET_URL` | unset      | Public URL serving the icons and `manifest.json` (see App icon) |
| `APP_URL`      | unset          | Public URL of the app, for the exported manifest |
| `GROK_ENABLED` / `GROK_BIN` / `GROK_MODEL` | `1` / `grok` / CLI default | Grok in Settings (4.7 or 4.6). Set `GROK_ENABLED=0` to hide it. `npm run check:grok` verifies vault confinement |
| `AUTO_COMMIT`  | `1`            | Set to `0` to disable auto-commit of Claude's vault changes |

## Deployment

Run the production server on the machine that has the vault and the Claude CLI:

```sh
cp .env.example .env.production.local   # fill in VAULT_PATH, PORT, BASE_PATH, AUTH, ...
npm run build                           # builds the UI for BASE_PATH
NODE_ENV=production npm start
```

- **Authentication.** The server refuses to listen on a non-local address without authentication.
  For a LAN or VPS, set `AUTH=token` and a long random `AUTH_TOKEN` (e.g. `openssl rand -hex 24`);
  each browser signs in once (30-day HttpOnly cookie). Serve it over HTTPS when it leaves your network.
  Behind Cloudflare Access, set `AUTH=cf-access` and `ALLOWED_EMAIL`; the server then also checks the
  `Cf-Access-Authenticated-User-Email` header on every request.
- **Claude CLI as a service.** A background service (launchd, systemd) usually can't use the CLI's
  interactive login. Create a long-lived token once with `claude setup-token`, store it in a file with
  mode 600, and point `CLAUDE_TOKEN_FILE` at it.
- **Running as a service.** Start `npm start` with `NODE_ENV=production` from the project folder; all
  other settings come from `.env.production.local`. Restart it after each `npm run build`.
- **Templates** in `deploy/`: a macOS launchd agent, a systemd user service, a Cloudflare Tunnel
  ingress rule and a Caddy reverse proxy (replace the placeholder paths and hostnames).
- **Reverse proxy / tunnel.** Route `https://<your-host><BASE_PATH>` to `http://127.0.0.1:<PORT>`
  (for example a Cloudflare Tunnel ingress rule with `path: ^<BASE_PATH>(/|$)`). Server-sent events
  are used for streaming; the server sends keep-alive pings so proxies don't drop them.

### App icon

The icons live in `web/public/icons/` (rounded `icon.svg` for browser tabs; full-bleed PNGs for home
screens, with the artwork inside the maskable safe zone). The app serves them and a web manifest
(`api/manifest.webmanifest`, start URL = `BASE_PATH`) itself.

If the app sits behind a login that browsers can't pass when fetching icons (for example Cloudflare
Access), host them publicly instead: set `PUBLIC_ASSET_URL`, `APP_URL` and `ICONS_EXPORT_DIR`, run
`npm run icons:export`, and serve that folder at `PUBLIC_ASSET_URL`. The server then points the page's
icon and manifest links there.

## Design

```
web/ (React + Vite)  --HTTP/SSE-->  server/ (Fastify)  --fs-->        Obsidian vault
                                                     --spawn-->     claude or grok -p --output-format stream-json
```

- `server/vault.ts`: vault access (tree, read/write, categories, search, wikilink resolution). Rejects path traversal, non-`.md` files and dot-folders such as `.obsidian`.
- `server/claude.ts`: builds prompts per mode and runs `claude` with the vault as cwd. Tools are limited to `Read,Grep,Glob,Write,Edit` plus `WebFetch,WebSearch` (pre-approved via `--allowedTools`, since headless runs cannot answer permission prompts), with `--permission-mode acceptEdits`, `--strict-mcp-config` and `--disable-slash-commands`. Web pages can contain prompt-injection text; Claude has no shell and file writes stay inside the vault, and auto-commit makes any run revertable. Parses the stream-json output into events (`session`, `text`, `tool`, `done`, `error`). `done` lists the files Claude wrote.
- `server/git.ts`: wraps the runner; after a run it commits exactly the changed files (`git commit --only`) and emits a `commit` event before `done`.
- `server/watcher.ts`: recursive `fs.watch` on the vault, debounced, reporting changed `.md` files and folders (hidden paths ignored).
- `server/cards.ts`: flashcard store and FSRS scheduling; `server/cardgen.ts`: card generation via `claude -p --json-schema` with no tools.
- `server/providers.ts`: AI providers. Claude and Grok each supply a streaming chat runner, a flashcard generator and an availability check; `server/assistant.ts` holds the shared prompts and types. Settings chooses which one runs.
- `server/app.ts`: REST API plus `POST /api/assistant`, which streams events as server-sent events using the provider and model chosen in Settings. Conversations continue through `--resume <sessionId>`. `GET /api/events` pushes `vault-change` events from the watcher.

### API

| Method | Path                     | Body / query                                         |
|--------|--------------------------|------------------------------------------------------|
| GET    | `/api/me`                | `{ email, auth: "none" \| "token" \| "cf-access", authenticated, logoutUrl }` |
| POST   | `/api/login`             | `AUTH=token`: `{ token }` → session cookie (or send `Authorization: Bearer <token>`) |
| POST   | `/api/logout`            | Clears the session cookie                            |
| GET    | `/api/tree`              |                                                      |
| GET    | `/api/note`              | `?path=cat/Note.md`                                  |
| PUT    | `/api/note`              | `{ path, content }` (create or overwrite)            |
| POST   | `/api/note`              | `{ path, content }` (create only; 409 if it exists)  |
| DELETE | `/api/note`              | `?path=cat/Note.md` (moves to `.trash/`)             |
| POST   | `/api/category`          | `{ path }`                                           |
| POST   | `/api/category/move`     | `{ from, to }` rename/move; `{ path, updatedNotes, cards, commit }` |
| POST   | `/api/note/move`         | Rename or move a note (`{ from, to }`); fixes links and cards, commits |
| DELETE | `/api/category`          | `?path=cat` (empty: removed; otherwise to `.trash/`) |
| PUT    | `/api/category/order`    | `{ parent, names }` custom order of child categories |
| POST   | `/share`                 | Share-menu target (multipart `title`, `text`, `url`, `files`); redirects into the app |
| GET    | `/api/share/:id`         | The shared content, once (expires after 10 minutes)  |
| GET    | `/api/push`              | Review reminders: public key and number of devices   |
| POST   | `/api/push/subscribe`, `/api/push/unsubscribe`, `/api/push/test` | Add or remove this device, or send a test notification |
| GET    | `/api/chats`             | Saved assistant chats (summaries, newest first)      |
| GET / PUT / DELETE | `/api/chats/:id` | Load, save (`{ title, provider, sessionId, turns }`) or delete a chat |
| GET    | `/api/history`           | `?path=cat/Note.md` → `{ available, versions: [{ hash, short, author, date, subject, path, byAssistant }] }` |
| GET    | `/api/history/version`   | `?path=…&hash=…` → `{ content, diff }`               |
| POST   | `/api/history/restore`   | `{ path, hash }` writes that version back and commits |
| POST   | `/api/history/undo`      | `{ hash }` undoes a commit (refuses if its files changed since) |
| GET    | `/api/backlinks`         | `?path=cat/Note.md` → `[{ path, name, snippet }]`    |
| GET    | `/api/tags`              | `[{ tag, count }]`, most used first                  |
| GET    | `/api/tags/notes`        | `?tag=mlir` → notes with the tag or a nested tag     |
| POST   | `/api/attachments`       | `?name=file.pdf`, body = the file (`application/octet-stream`); saves to `attachments/` |
| DELETE | `/api/attachments`       | `?path=attachments/file.pdf`                         |
| GET    | `/api/attachment`        | `?target=pic.png&from=cat/Note.md` → the image (vault images only) |
| GET    | `/api/settings`          | `{ dailyCardLimit, newCardsPerDay, categoryOrder, aiProvider, aiModel }` |
| PUT    | `/api/settings`          | partial update, whole numbers 0-9999                 |
| GET    | `/api/graph`             | `{ nodes: [{ id, name, category, links }], edges: [{ source, target }] }` |
| GET    | `/api/stats/notes`       | Note statistics                                      |
| GET    | `/api/stats/review`      | `?days=30` (1-365) review statistics and forecast    |
| GET    | `/api/search`            | `?q=term`                                            |
| GET    | `/api/resolve`           | `?target=Note` (wikilink target)                     |
| GET    | `/api/events` (SSE)      | Stream of `{ type: "vault-change", paths }`          |
| GET    | `/api/cards`             | `?note=cat/Note.md` (optional filter)                |
| POST   | `/api/cards`             | `{ notePath, cards: [{ front, back }] }`             |
| POST   | `/api/cards/generate`    | `{ notePath }` → `{ cards }` drafts (not saved)      |
| POST   | `/api/cards/:id/review`  | `{ grade: 1-4 }` (Again, Hard, Good, Easy)           |
| DELETE | `/api/cards/:id`         |                                                      |
| GET    | `/api/review`            | `?category=mlir` (optional); due queue with counts and per-grade next due times |
| GET    | `/api/review/categories` | Categories with cards: `[{ category, due, new, total }]` |
| GET    | `/api/assistant`         | Active AI provider/model and the available providers with their models |
| POST   | `/api/assistant` (SSE)      | `{ mode: ask/create/expand, prompt, notePath?, category?, sessionId? }` |

## Development

```sh
npm test             # vitest
npm run typecheck
```

## Roadmap

- Render embedded notes (`![[Note]]`)
- Rename/move notes
- More AI providers (e.g. Codex)

## License

[Apache License 2.0](LICENSE). Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
