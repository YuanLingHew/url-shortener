# CLAUDE.md

URL shortener built to learn system design. Prefer a simple version that works end-to-end over a polished one.
Phase 1 scope: `POST /shorten_url/` (validate + shorten) and `GET /shorten_url/:key` (302 redirect / 404), with tests.

## Where to look

| Need                                                                                    | Open                          |
| --------------------------------------------------------------------------------------- | ----------------------------- |
| Requirements and motivating scenario                                                    | `docs/REQUIREMENTS.md`        |
| API contract, key generation, validation rules, Redis schema, module layout, test plan  | `docs/DESIGN.md`              |
| Next phase (tracking/BI), deferred work, accepted tradeoffs                             | `docs/FUTURE_IMPROVEMENTS.md` |
| Build plan: milestones, per-milestone scope, tests and done criteria                    | `docs/MILESTONES.md`          |
| Domain terms (Link, Destination, Key, Short URL, Accessible, Visit…) and words to avoid | `docs/GLOSSARY.md`            |
| System design diagram                                                                   | `docs/flowchart.png`          |

Put new project docs in `docs/` and add a row above. Keep this file under 200 lines and limited to what's needed at the start of a session.

## Stack

- NestJS 12 + TypeScript, **ESM** (`"type": "module"`, `module: nodenext`)
- Redis via `ioredis`. Validation via `class-validator` + global `ValidationPipe`. Config via `@nestjs/config`
- Vitest (unit `*.spec.ts`, e2e `*.e2e-spec.ts`), Supertest, `@testcontainers/redis` for e2e
- oxlint + Prettier

## Commands

```bash
docker compose up -d redis   # local Redis (AOF on)
npm run start:dev            # watch mode, http://localhost:3000
npm test                     # unit tests (no Docker needed)
npm run test:e2e             # e2e tests, needs Docker running (Testcontainers)
npm run lint                 # oxlint --type-aware
npm run format               # prettier
```

## Directory map

```
src/
  main.ts, app.module.ts, configure-app.ts (global pipes, shared with e2e)
  config/       env validation
  redis/        REDIS_CLIENT provider
  shortener/    controller, service, dto/, key-generator, link.repository, url-checker.service, ip-guard
test/           e2e specs + test-app.ts helper (Testcontainers Redis + full app)
docs/           design and planning docs (see table above)
```

## Decisions already made (details and reasons in docs/DESIGN.md)

- Response: `201 { key, shortUrl, url }`. `shortUrl` is built from `BASE_URL`, never from the `Host` header.
- Keys: 7-character random base62 (`crypto.randomInt`), saved with `SET link:{key} <json> NX`, up to 5 retries on collision.
- Every POST creates a **new key**, even for a duplicate URL (each location's QR code needs its own key).
- Redirect: `302` + `Cache-Control: no-store` (keeps future tracking possible; no browser caching).
- Status codes: `400` bad input · `422` well-formed but inaccessible or private/internal target · `404` unknown or malformed key · `503` Redis down.
- Accessibility check: HEAD → GET fallback, follow redirects manually (≤5 hops), 5s timeout, SSRF guard on every hop.
  `404/410/5xx`/network errors are rejected. `401/403/429` are accepted (social sites block bots).
- `LinkRepository` and `UrlChecker` are injected through DI tokens. E2E tests stub `UrlChecker` and never call the internet.

## Conventions

- ESM: relative imports **must** end in `.js` (e.g. `import { X } from './x.js'`).
- Use the terms in `docs/GLOSSARY.md` in new code, comments and docs.
- Controllers only handle HTTP. Logic goes in services, Redis access only in the repository.
- Every requirement in `docs/DESIGN.md` §9 needs a matching test.
- Follow the global doc-comment style (function header blocks + short grouped inline comments).

## Gotchas

- Vitest transpiles without `tsc`. If Nest DI resolves constructor params as `undefined` in tests, decorator
  metadata isn't being emitted: use explicit `@Inject(TOKEN)` or configure the transformer to emit metadata.
- Vite sets `process.env.BASE_URL='/'` in tests. `ConfigModule.forRoot` validates env when `app.module.ts` is first
  imported, so e2e tests must set env vars first and import `AppModule` afterwards (`test/test-app.ts` does this).
- `ALLOW_PRIVATE_TARGETS=true` exists only so UrlChecker unit tests can hit a local server. Never enable it elsewhere.

## Status

Phase 1 is complete (M0–M5). Next: the tracking phase, split as described in `docs/MILESTONES.md` "After phase 1".
Work one milestone per session. Scope, tests and "done when" are in `docs/MILESTONES.md`.
**Never commit after a milestone.** The user reviews and commits manually. Suggest a commit message instead
(format: `M<n>: <summary>`, e.g. `M2: shorten and redirect endpoints with unit and e2e tests`).
End every milestone with a summary of what was built and how to test it by hand (`docs/MILESTONES.md` step 6).
Milestone progress is tracked in the checklist in `docs/MILESTONES.md`.
