# CLAUDE.md — Knowledge Steward

Web app for browsing, growing and reviewing an Obsidian vault with an AI assistant CLI.
Stack: TypeScript, Fastify (`server/`), React + Vite (`web/`), shared helpers (`shared/`), vitest (`test/`).
See README.md for features, configuration, API and deployment.

Machine-specific instructions (deployment targets, paths) belong in `CLAUDE.local.md`, which is
git-ignored; read it if present.

## Git workflow (required)

- The project is managed with git. **Commit every change as soon as it is done and verified**; never leave work uncommitted at the end of a task (`git status` must be clean).
- **One logical change per commit.** Split work into meaningful patches, for example:
  - refactors (no behavior change) separate from features and bug fixes;
  - a bug found while working on something else gets its own commit;
  - server/API, UI, and docs-only changes may be separate commits when each stands on its own.
- Each commit includes the tests for the change, and the README update if user-facing behavior, commands, configuration or the API changed.
- Run `npm run typecheck` and `npm test` before every commit; never commit failing tests.
- Message format: imperative subject of at most 72 characters ("Add …", "Fix …", "Move …"), blank line, then a short body explaining what changed and why.
- If unrelated edits ended up in one file, stage them separately (`git apply --cached` of the relevant hunks) rather than mixing them into one commit.
- Don't amend or rewrite published history, and don't force anything.

## No personal data in the repository

- Personal or deployment-specific values (names, emails, domains, paths, service labels, tokens) go in git-ignored files only: `.env.local`, `.env.<mode>.local`, `CLAUDE.local.md`.
- Tracked files, tests, fixtures, screenshots and commit messages must stay generic. Use the demo vault and placeholders (`example.com`, `~/notes`).

## Development rules

- **Tests first (TDD):** write or extend a failing test in `test/`, then implement. Pure logic belongs in testable modules (`server/*.ts`, `shared/*.ts`, `web/src/*.ts`).
- Keep changes focused; match the surrounding code style (2-space indent, camelCase, small comments only where intent isn't obvious).
- UI styling uses the CSS tokens in `web/src/styles.css` (light and dark). Chart and graph colors must pass the dataviz palette validator for both modes.
- App data lives in `<vault>/.steward/` (`cards.json`, `reviews.jsonl`, `settings.json`).

## Verifying UI changes

- Check UI changes in a real browser (Playwright) at desktop (1440px) and phone (390px) sizes.
- **Never write to a real vault while testing.** Run a second server against a throwaway copy:
  ```sh
  VAULT_PATH=/tmp/test-vault PORT=3199 npx tsx server/index.ts
  API_TARGET=http://127.0.0.1:3199 npx vite --port 5199 --strictPort --bypass-lock
  ```
- Stop test servers **by port** (`lsof -iTCP:3199 -sTCP:LISTEN`), never with a broad `pkill` pattern.
- If the session itself runs inside Claude Code, start the dev server without its OAuth token: `env -u CLAUDE_CODE_OAUTH_TOKEN npm run dev`.

## Deploying

Build with `npm run build` (reads `BASE_PATH` from the env files) and restart the production service.
The exact service and URL for this machine are in `CLAUDE.local.md`. Never read or print token files.
