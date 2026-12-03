# Working on this repo

AI Feature Starter: a reusable agent core (`server/src/core/`) with pluggable domains (`server/src/domains/`),
an Express API and a React web app (`client/`). The README explains the design; read it before larger changes.

## After every change

Run these from the repo root, and fix anything they report before finishing:

```bash
npm run format       # Prettier, for every file in the repo (CI fails on unformatted code)
npm run typecheck    # server and web app
npm test             # server tests; no network or API keys needed
```

In Claude Code, a hook (`.claude/settings.json`) also formats each file as it's edited.

## Conventions

- **Core or domain.** Code that any use case needs goes in `server/src/core/`, and must not mention a particular
  domain. Anything specific to one use case goes in its domain folder. A domain's settings go in its own
  `config.ts` and `.env.example`.
- **Tools never take SQL, URLs or other people's ids from the model.** Build queries with parameters, links from
  the data, and look up the signed-in user's records through `currentUser()` (`core/auth.ts`).
- **Tools that change something need approval.** Give them an `approval` (see `core/actions.ts`), so the model
  only proposes the action and the person approves it.
- **Outside APIs go through `fetchJson()`** (`core/http.ts`), for timeouts, retries and caching. Credit the source
  when its terms ask for it.
- **Numbers come from code.** If an answer needs arithmetic, a tool does it.
- **Tests.** Add a test for any core behaviour you change (`server/test/`, using the fake model server in
  `test/helpers.ts`), and one for a new domain's key promise in `test/domains.test.ts`. Add eval cases for new
  behaviour that depends on the model.
- **Docs.** Update the README (and a domain's own README) when you change settings, commands, the API or the layout.
  New settings also go in `server/.env.example`.
- **Secrets.** Never commit `.env` files, document indexes (`rag-index.json`) or feedback logs (`*.jsonl`).
