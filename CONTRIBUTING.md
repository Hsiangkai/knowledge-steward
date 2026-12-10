# Contributing

Thanks for helping improve Knowledge Steward!

## Setup

Requirements: Node.js 22.12+, and a logged-in assistant CLI — [Claude Code](https://docs.claude.com/en/docs/claude-code)
or [Grok](https://x.ai) (only needed for the assistant and flashcard generation).

```sh
npm install
cp .env.example .env.local        # set VAULT_PATH (try the demo vault: examples/vault)
npm run dev                       # http://127.0.0.1:5173
npm test                          # unit and API tests (vitest)
npm run typecheck
```

## Making changes

- **Write tests first.** Add or extend a test in `test/` that fails, then implement. Keep logic in
  small testable modules (`server/`, `shared/`, `web/src/*.ts`).
- **One logical change per commit.** Keep refactors separate from features and fixes. Use an
  imperative subject of at most 72 characters and explain the why in the body.
- **Update the README** when you change features, configuration, commands or the API.
- **Check UI changes in a browser** at desktop and phone widths, in light and dark mode. Test against a
  copy of a vault, never your real one.
- **No personal data.** Tests, fixtures, screenshots and docs must not contain real names, emails,
  domains or paths. Use the demo vault and placeholders such as `example.com`.

## Pull requests

Run `npm run typecheck` and `npm test` before opening a pull request, describe what changed and why,
and include screenshots for UI changes.
