# Security

Knowledge Steward runs an AI assistant CLI that can **read and write files in your vault** and,
unless disabled, **fetch web pages**. Treat access to the web interface like access to your notes.

## How the app limits risk

- **Listening:** the server binds to `127.0.0.1` by default and refuses to listen on any other
  address without authentication (`AUTH=token` or `AUTH=cf-access`).
- **Authentication:** `AUTH=token` uses a long shared secret; browsers get an HttpOnly,
  SameSite=Strict session cookie (Secure over HTTPS) that stores a hash of the token, never the token.
  `AUTH=cf-access` additionally checks the Cloudflare Access email header on every request.
- **Assistant tools:** the Claude CLI runs with only `Read`, `Grep`, `Glob`, `Write`, `Edit` and,
  unless `CLAUDE_WEB=0`, `WebFetch`/`WebSearch`. It has **no shell**, no MCP servers and no skills, and
  file access is confined to the vault (its working directory).
- **Grok:** offered in Settings next to Claude (hide it with `GROK_ENABLED=0`). It runs in the Grok
  CLI's `strict` sandbox, which the OS enforces: reads are limited to the vault, system files and
  Grok's own folder, writes to the vault and temp folders. Its imports of Claude Code, Codex and Cursor
  configuration (skills, MCP servers, hooks, instructions) are switched off. `npm run check:grok`
  verifies this on your machine.
- **Uploads:** files attached in the chat are limited to images, PDFs and plain text (20 MB each, 5 per
  message), stored under the vault's `attachments/` folder with sanitized, non-overwriting names.
- **Files:** note and attachment routes reject paths outside the vault and hidden folders
  (`.obsidian`, `.git`, `.steward`, `.trash`). Deleted notes and categories go to `.trash/`.
- **Undo:** with `AUTO_COMMIT=1` (default) and a vault that is a git repository, every assistant run
  and every category rename, move or delete is committed, so it can be reverted.
- **Rendering:** notes are rendered as Markdown with raw HTML escaped; Mermaid runs in strict mode;
  vault SVGs are served with a no-script Content-Security-Policy.

## Things to keep in mind

- **Prompt injection.** Web pages (and notes) the assistant reads can contain instructions aimed at
  it. Because the assistant can write to the vault, a malicious page could make it change notes.
  Keep the vault under git, review the assistant's commits, or set `CLAUDE_WEB=0`.
- **Use HTTPS** whenever the app is reachable beyond your own machine.
- **Secrets:** keep tokens in files with mode 600 (`AUTH_TOKEN_FILE`, `CLAUDE_TOKEN_FILE`) and
  personal settings in git-ignored `.env*.local` files.

## Reporting a vulnerability

Please report security issues privately through the repository's **Security → Report a
vulnerability** page (GitHub private vulnerability reporting) rather than a public issue. Include
steps to reproduce and the affected version or commit.
