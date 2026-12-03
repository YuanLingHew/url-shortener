# Milestones

Phase 1 split into milestones, each small enough for **one fresh session**. Every milestone ships working code
**with its own tests**, so it can be verified and committed before the session ends. Tests are written alongside
each milestone instead of in one step at the end (as in DESIGN.md §11). The order of the work is otherwise the same.

## How to run a milestone session

1. Start a new session with: `Implement M<n> from docs/MILESTONES.md`.
2. Read only the sections listed under **Read first**. Read code from earlier milestones only where you need it.
3. Stay inside **Scope**. Anything outside it goes into a later milestone or `FUTURE_IMPROVEMENTS.md`.
4. Finish with the **Done when** checks: `npm test`, `npm run test:e2e` (if listed), `npm run lint`, `npm run format`.
5. Tick the milestone in the checklist below and in CLAUDE.md's Status. **Do not commit**: the user reviews the
   changes and commits manually.
6. End the session with a report in the chat (not a file):
   - **What was built:** 2–4 bullets on what the milestone adds, from the user's side
     (e.g. "`POST /shorten_url/` now returns a 7-char Key and a Short URL").
   - **Try it yourself:** commands to copy and run (start-up such as `docker compose up -d redis` and
     `npm run start:dev`, then `curl` calls or a browser URL). For each command, explain in plain words what it does
     (including what its flags do the first time they appear) and what it checks, then what you should see: the
     status code and the key parts of the response. Every command must run as pasted in Git Bash: no
     `<placeholder>` text (the shell reads `<` and `>` as redirects); pass values between steps with a shell
     variable (e.g. `KEY=$(...)`, then `$KEY`). Include at least one failure case (e.g. `400`, `404`). If nothing can be tried
     by hand (e.g. M0, or a test-setup-only milestone), say so in one line and point to the tests that cover it.
   - **Suggested commit message** (format: `M<n>: <summary>`).

## Checklist

- [x] M0 Baseline commit
- [x] M1 Foundation: config, Redis, test harness
- [x] M2 Shorten + redirect (no accessibility check yet)
- [x] M3 Target safety: IP guard + DNS check
- [x] M4 Reachability check (HEAD/GET, manual redirects, timeout)
- [ ] M5 Edge-case audit + README

---

## M0: Baseline commit

**Goal:** a clean starting point so every later milestone has a reviewable diff.

- Check that the scaffold builds and its default tests pass (`npm test`, `npm run build`).
- Commit everything currently in the repo (scaffold + docs).

**Done when:** `git log` shows one commit and `git status` is clean.

---

## M1: Foundation (config, Redis, test harness)

**Goal:** the app boots against Redis, with env validation, and the e2e harness runs against a real Redis container.
No shortener logic yet.

**Read first:** DESIGN.md §2, §6, §7, §8. CLAUDE.md Gotchas.

**Scope**

- Install: `@nestjs/config`, `ioredis`, `class-validator`, `class-transformer`, `@testcontainers/redis` (dev).
- Remove the scaffold `AppController`, `AppService`, `app.controller.spec.ts` and `test/app.e2e-spec.ts`.
- `src/config/env.validation.ts`: validate `PORT`, `BASE_URL`, `REDIS_URL`, `URL_CHECK_TIMEOUT_MS`,
  `ALLOW_PRIVATE_TARGETS` with the defaults from §8. Bad config fails at startup.
- `src/redis/redis.module.ts`: `REDIS_CLIENT` provider (ioredis), `quit()` on shutdown. Fail fast if Redis is down at startup.
- `src/main.ts`: global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`), shutdown hooks, port from config.
- `docker-compose.yml`: Redis service with `appendonly yes`.
- `.env.example` with the §8 defaults.
- Fix the Vitest decorator-metadata issue now (see Gotchas) so later milestones don't run into it.
- A reusable e2e helper in `test/` that starts a Redis container, builds the Nest app and tears both down.

**Tests**

- Unit: env validation accepts the defaults and rejects a bad value (e.g. non-numeric `PORT`).
- E2E smoke: the app boots against the Testcontainers Redis, and `REDIS_CLIENT` answers `PING`.

**Done when:** `docker compose up -d redis && npm run start:dev` starts cleanly; `npm test`, `npm run test:e2e`,
`npm run lint` pass.

---

## M2: Shorten + redirect (end-to-end, no accessibility check yet)

**Goal:** both endpoints work end-to-end. `UrlChecker` exists as a DI token bound to a pass-through
implementation, so M3/M4 can add the real check without touching the service or controller.

**Read first:** DESIGN.md §3, §4, §5 step 1, §6, §7 (request flows), §9.

**Scope**

- `dto/shorten-url.dto.ts`: trim, `@IsString`, `@IsNotEmpty`, `@MaxLength(2048)`, `@IsUrl` (http/https,
  protocol required, TLD required), reject embedded credentials. Store `new URL(trimmed).href` (DESIGN.md §5 step 1).
- `key-generator.ts`: 7-char base62 via `crypto.randomInt(62)`.
- `link.repository.ts`: `LinkRepository` interface + DI token, and `RedisLinkRepository`
  (`saveIfAbsent` with `SET link:{key} <json> NX`, `find`).
- `url-checker.service.ts`: `UrlChecker` interface + DI token. A placeholder that always passes.
- `shortener.service.ts`: check → generate key → save, up to 5 attempts, then `500`.
- `shortener.controller.ts`: `POST /shorten_url/` → `201 { key, shortUrl, url }` (`shortUrl` from `BASE_URL`).
  `GET /shorten_url/:key` → regex check built from `KEY_LENGTH` (`^[0-9A-Za-z]{7}$`), `302` + `Cache-Control: no-store`, or `404`.
- Redis errors at runtime → `503` (exception filter or repository-level mapping). The process doesn't crash.

**Tests**

- Unit `key-generator`: length 7, all base62, 10k samples have no duplicates.
- Unit `shortener.service` (in-memory fake repo): collision → retry; retries used up → error; failed check → nothing saved.
- E2E (§9 table, all rows except the 422 one): 201 shape, every 400 case, 302 + `Location` + `no-store`,
  404 for unknown and malformed keys, duplicate URL → two keys that both redirect, Redis stopped → 503.

**Done when:** you can `curl` a URL to shorten it and the short link redirects in a browser; all tests and lint pass.

---

## M3: Target safety (IP guard + DNS check)

**Goal:** reject URLs that point at private/internal addresses or at the service itself (`422`).

**Read first:** DESIGN.md §5 step 2, §10 (SSRF items). The `UrlChecker` token from M2.

**Scope**

- `ip-guard.ts`: pure function `isPrivateIp(ip)` covering loopback, RFC 1918, link-local (incl. `169.254.169.254`),
  CGNAT `100.64/10`, multicast, unspecified, IPv6 loopback/ULA/link-local, IPv4-mapped IPv6.
- In `UrlChecker`: resolve the hostname (`dns.lookup` with `all: true`); reject if **any** address is private;
  reject hosts that match `BASE_URL`; bypass the private check only when `ALLOW_PRIVATE_TARGETS=true`.
  Export this as a helper so M4 can run it on every redirect hop.
- Failure → `422` with a clear message.

**Tests**

- Unit `ip-guard`: a table of private vs public IPv4/IPv6 addresses.
- Unit target check: `localhost`, `127.0.0.1`, `10.0.0.1`, own `BASE_URL` host → rejected; unresolvable host → rejected.
- E2E: the stubbed `UrlChecker` rejects → `422`, and Redis contains no `link:*` key.

**Done when:** posting `http://169.254.169.254/` or `http://10.0.0.1/` returns `422` (`http://localhost:6379` returns `400`:
the DTO requires a TLD, so it never reaches the target check); all tests pass.

---

## M4: Reachability check

**Goal:** the URL must actually be accessible, following the "accessible" table in DESIGN.md §5.

**Read first:** DESIGN.md §5 step 3 and the "What counts as accessible" table. M3's target-check helper.

**Scope**

- Node `fetch` with `redirect: 'manual'`: `HEAD` first, retry with `GET` on `405`/`501`.
- Follow up to 5 hops by hand, running the M3 target check on each `Location` (resolve relative locations).
- `AbortSignal.timeout(URL_CHECK_TIMEOUT_MS)` for the whole check. Browser-like `User-Agent`.
- Verdicts: `2xx`/`3xx`/other `4xx` (incl. `401/403/429`) → accessible; `404`/`410`/`5xx`/network/TLS/timeout/too many hops → `422`.
- Fallback if this runs long (DESIGN.md §11): use `redirect: 'follow'` and note the SSRF gap in FUTURE_IMPROVEMENTS.

**Tests** (unit, in-process `http.createServer`, `ALLOW_PRIVATE_TARGETS=true`)

- 200 → ok; 404 / 410 / 500 → rejected; 403 → ok; HEAD 405 → GET fallback ok; slow server → rejected after timeout;
  redirect chain > 5 hops → rejected; redirect to a private IP rejected when the guard is on.

**Done when:** posting a real public URL works locally, a dead URL returns `422`; all tests pass, none call the internet.

---

## M5: Edge-case audit + README

**Goal:** check phase 1 against the spec and document it for a reviewer.

**Read first:** DESIGN.md §9, §10. REQUIREMENTS.md.

**Scope**

- Go through every §10 checklist item: add a test or fix where one is missing, and tick it in DESIGN.md.
- Check that every row in §9 has a matching test (CLAUDE.md convention).
- Make sure doc comments follow the global style throughout.
- `README.md`: what it is, how to run it (docker compose, env, dev server, tests), example `curl`s, key decisions
  (link to DESIGN.md), accepted tradeoffs, and what's left (link to FUTURE_IMPROVEMENTS.md).
- Update CLAUDE.md Status. Phase 1 is complete.

**Done when:** a fresh clone can follow the README to a working redirect; `npm test`, `npm run test:e2e`, `npm run lint` pass.

---

## After phase 1

The tracking phase (FUTURE_IMPROVEMENTS.md §1) can be split the same way: link metadata (location/channel) →
async visit recording (counters, HyperLogLog, stream) → stats endpoint → QR endpoint.
