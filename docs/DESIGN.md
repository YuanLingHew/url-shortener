# Design: URL Shortener Prototype

> Scope: the **phase 1 requirements** in [REQUIREMENTS.md](./REQUIREMENTS.md) (shorten + redirect + tests).
> Tracking / BI is deferred to the next phase. See [FUTURE_IMPROVEMENTS.md](./FUTURE_IMPROVEMENTS.md).

## 1. Goals and non-goals

**Goals**

- `POST /shorten_url/` accepts `{ "url": "<Destination>" }`, checks that the Destination is well-formed **and Accessible**, and returns a Key.
- `GET /shorten_url/<key>` redirects to the Destination, or returns `404` if the Key is unknown.
- Automated tests cover every requirement above.
- Keep the design open to per-location tracking, which is where the product goes next.

**Non-goals (for phase 1)**

- Authentication / authorisation (explicitly out of scope).
- Visit tracking, analytics, QR generation, link editing/expiry.
- Horizontal scaling and production hardening beyond what follows naturally from the design.

## 2. Tech stack

| Concern        | Choice                                      | Why                                                        |
| -------------- | ------------------------------------------- | ---------------------------------------------------------- |
| Runtime / lang | Node.js + TypeScript (ESM, `nodenext`)      | Already scaffolded                                         |
| Web framework  | NestJS 12 (Express adapter)                 | DI makes the URL checker and storage easy to swap in tests |
| Data store     | Redis (`ioredis` client)                    | Fast key→value lookups; good primitives for later tracking |
| Validation     | `class-validator` + `class-transformer`     | Nest-native `ValidationPipe`                               |
| Config         | `@nestjs/config` (env vars)                 | 12-factor config, easy to override in tests                |
| Tests          | Vitest + Supertest + Testcontainers (Redis) | Real Redis in e2e tests, no manual setup                   |
| Local infra    | `docker-compose.yml` (Redis, AOF enabled)   | One command to run the service locally                     |

## 3. API contract

### 3.1 `POST /shorten_url/`

Request (`Content-Type: application/json`):

```json
{ "url": "https://www.instagram.com/p/abc123/" }
```

**Response: `201 Created`** (decision: a JSON envelope, not a raw string)

```json
{
  "key": "aB3xY9z",
  "shortUrl": "http://localhost:3000/shorten_url/aB3xY9z",
  "url": "https://www.instagram.com/p/abc123/"
}
```

- `key` is the short identifier for the link.
- `shortUrl` saves clients from building the URL themselves, and is what goes into the QR code. It is built from `BASE_URL`, not from the request's `Host` header, so a spoofed header can't change it.
- `url` echoes the stored Destination (normalised, see §5 step 1), so the caller can confirm what was saved.
- An envelope can gain fields later (e.g. `location`, `qrCodeUrl`) without breaking clients.

**Error responses** (Nest's default error body `{ statusCode, message, error }`):

| Status | When                                                                                                                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | Body isn't a JSON object, `url` is missing or not a string, unknown extra fields, not `http(s)`, host has no TLD (e.g. `localhost`), longer than 2048 characters, or contains credentials (`user:pass@`) |
| `422`  | The URL is well-formed but **not accessible**, or points at a private/internal address (§5)                                                                                                              |
| `503`  | Redis is unavailable                                                                                                                                                                                     |
| `500`  | Key generation used up its retries (should never happen in practice, §4.2)                                                                                                                               |

**Duplicates (decision):** every POST creates a **new key**, even for a URL that is already stored.
The tracking goal needs one QR code per physical location, all pointing at the same post. Each code
needs its own key so traffic can be attributed to the location.

### 3.2 `GET /shorten_url/:key`

| Outcome                                         | Response                                                          |
| ----------------------------------------------- | ----------------------------------------------------------------- |
| Key exists                                      | `302 Found`, `Location: <Destination>`, `Cache-Control: no-store` |
| Key unknown                                     | `404 Not Found`                                                   |
| Key malformed (not `^[0-9A-Za-z]{KEY_LENGTH}$`) | `404 Not Found`, returned **without** a Redis lookup              |
| Redis unavailable                               | `503 Service Unavailable`                                         |

**Redirect code (decision): `302 Found`.**

- A `301` is cached by browsers, often indefinitely, so repeat scans would never reach the server. That breaks the
  visit tracking we plan to add, and the destination could never be changed or taken down.
- `302` plus `Cache-Control: no-store` sends every visit through the service. This costs one extra round-trip per
  scan, which is negligible next to loading the destination page.
- `307` would also work. For GET-only links the only difference is that it strictly keeps the request method,
  so `302` was chosen because every client handles it.

Trailing slashes: Express routing is not strict, so `/shorten_url` and `/shorten_url/` both match.

## 4. Key generation

### 4.1 Format

- **7 characters, base62** (`0-9A-Za-z`). 62⁷ ≈ **3.5 × 10¹²** possible keys.
- Each character is drawn with `crypto.randomInt(62)`, a cryptographic RNG with no modulo bias.
- Why random rather than a counter: keys can't be enumerated or guessed (a competitor can't scrape every campaign
  link or estimate volume), and there is no single counter that all instances must coordinate on.
- Why not UUID: 36 characters makes the QR code denser and the link ugly.

### 4.2 Collision handling

- The link is saved with `SET link:{key} <value> NX`. Redis checks for an existing key and writes in one atomic
  step, so two requests can never claim the same key.
- If the key is already taken, generate a new one and retry, **up to 5 attempts**, then fail with `500`.
- Risk: with 1M stored links the chance that one attempt collides is about 1M / 3.5 × 10¹² ≈ 3 × 10⁻⁷, so retries
  are effectively never needed. Raise the key length to 8 characters if the keyspace starts filling up.
- The key-format regex is built from a single `KEY_LENGTH` constant. Printed QR codes can't be reissued, so a longer
  key length must **add** to the accepted lengths (`{7,8}`), never replace the old one.

## 5. URL validation ("valid **and accessible**")

Validation runs as a pipeline, cheapest step first. The first failure stops it.

1. **Syntax (DTO, → 400)**: `@IsString`, `@IsNotEmpty`, `@MaxLength(2048)`,
   `@IsUrl({ protocols: ['http','https'], require_protocol: true, require_tld: true })`, and no embedded credentials.
   The value is trimmed first, then stored as `new URL(value).href` (WHATWG form: punycode host, lowercase scheme and host,
   percent-encoded path). Path and query case are kept. `Location` headers must be ASCII, so an IDN host has to be
   punycoded before it can be redirected to. A bare origin gains a trailing slash (`https://a.com` → `https://a.com/`).
2. **Target safety (→ 422)**: resolve the hostname with DNS and reject any loopback, private (RFC 1918),
   link-local, CGNAT, multicast, unspecified or IPv6 ULA address. The server fetches whatever URL a user submits,
   so without this check anyone could use the shortener to probe our internal network (SSRF). Also reject links to the
   service's own `BASE_URL` host, so a Short URL can't point at another Short URL. The comparison is by hostname only
   (lowercased, punycoded, port and path ignored). Aliases of our host, such as its raw IP, are not detected.
3. **Reachability (→ 422)**: send a request with Node's built-in `fetch`.
   - Send `HEAD` first. If the server answers `405` or `501` (HEAD not supported), retry once with `GET`.
   - Follow redirects **by hand** (`redirect: 'manual'`), up to **5 hops**, re-running step 2 on each `Location`.
     A public URL could otherwise redirect to an internal address.
   - Overall timeout **5s** (`AbortSignal.timeout`, set with `URL_CHECK_TIMEOUT_MS`).
   - Send a browser-like `User-Agent`, because some sites block default bot agents.

**What counts as "accessible" (decision):**

| Final response                                                          | Verdict      | Reason                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `2xx`, `3xx`                                                            | accessible   |                                                                                                                                                                                                      |
| `401`, `403`, `429` and other `4xx` not listed below                    | accessible   | The host exists and responded. Social platforms often return these to server-side requests (login walls, bot blocks), and rejecting them would block the main use case (sharing social media posts). |
| `404`, `410`                                                            | **rejected** | The resource doesn't exist                                                                                                                                                                           |
| `5xx`                                                                   | **rejected** | The destination is broken right now                                                                                                                                                                  |
| DNS failure, connection refused, TLS error, timeout, too many redirects | **rejected** |                                                                                                                                                                                                      |

Known limitations of this check (checked once at creation, submitted URL stored, DNS rebinding, own-host aliases) are
listed in [FUTURE_IMPROVEMENTS.md §6](./FUTURE_IMPROVEMENTS.md#6-known-tradeoffs-accepted-in-phase-1).

## 6. Data model (Redis)

| Key          | Type   | Value                                           | TTL  |
| ------------ | ------ | ----------------------------------------------- | ---- |
| `link:{key}` | String | JSON `{ "url": string, "createdAt": ISO-8601 }` | none |

- Stored as a JSON string so it can be written in one atomic `SET … NX` (§4.2). New metadata fields
  (e.g. `location`) can be added to the JSON without a migration.
- `docker-compose.yml` runs Redis with `appendonly yes`, so links survive a restart. In-memory storage would be enough to start with,
  but Links that disappear on restart would break printed QR codes.
- Tracking data goes in **separate keys** (see FUTURE_IMPROVEMENTS), so the redirect lookup stays a single `GET`.

## 7. Module layout

```
src/
  main.ts                          # bootstrap, shutdown hooks, port
  app.module.ts                    # wires ConfigModule, RedisModule, ShortenerModule
  configure-app.ts                 # global ValidationPipe, shared by main.ts and e2e tests
  config/
    env.validation.ts              # validates env vars at startup (fail fast)
  redis/
    redis.module.ts                # provides REDIS_CLIENT (ioredis), quits on shutdown
  shortener/
    shortener.module.ts
    shortener.controller.ts        # HTTP only: routes, status codes, redirect
    shortener.service.ts           # orchestration: validate → generate key → persist
    dto/shorten-url.dto.ts         # request validation (§5 step 1)
    key-generator.ts               # base62 random key (§4)
    link.repository.ts             # LinkRepository interface + RedisLinkRepository
    url-checker.service.ts         # target safety + reachability (§5 steps 2–3)
    ip-guard.ts                    # pure function: is this IP private/internal?
test/
  app.e2e-spec.ts                  # app boots against a real Redis, REDIS_CLIENT answers PING
  shortener.e2e-spec.ts            # full HTTP tests against a real Redis (Testcontainers), UrlChecker stubbed
  target-safety.e2e-spec.ts        # real UrlChecker: private/own-host targets → 422 (no internet needed)
  redis-down.e2e-spec.ts           # Redis stopped at runtime → 503
  test-app.ts                      # e2e helper: starts Redis container + app, tears both down
```

- The scaffold's `AppController` / `AppService` are removed.
- `LinkRepository` and `UrlChecker` are injected through DI tokens. Unit tests swap in in-memory fakes, and
  e2e tests override `UrlChecker` so they never call the public internet.

### Request flow: `POST /shorten_url/`

```
Controller ─► ValidationPipe (DTO, 400)
          ─► ShortenerService.shorten(url)
               ├─ UrlChecker.assertAccessible(url)        → 422 on failure
               └─ loop ≤5: key = KeyGenerator.next()
                           LinkRepository.saveIfAbsent(key, record)   (SET NX)
          ◄─ 201 { key, shortUrl, url }
```

### Request flow: `GET /shorten_url/:key`

```
Controller ─► key matches ^[0-9A-Za-z]{KEY_LENGTH}$ ? else 404
          ─► LinkRepository.find(key) → null ? 404
          ◄─ 302 Location: url, Cache-Control: no-store
```

## 8. Configuration

| Env var                 | Default                  | Purpose                                                            |
| ----------------------- | ------------------------ | ------------------------------------------------------------------ |
| `PORT`                  | `3000`                   | HTTP port                                                          |
| `BASE_URL`              | `http://localhost:3000`  | Used to build `shortUrl` and to detect links to the service itself |
| `REDIS_URL`             | `redis://localhost:6379` | Redis connection                                                   |
| `URL_CHECK_TIMEOUT_MS`  | `5000`                   | Reachability-check timeout                                         |
| `ALLOW_PRIVATE_TARGETS` | `false`                  | **Tests only.** Lets UrlChecker unit tests hit a local HTTP server |

## 9. Testing strategy

**Unit tests** (`src/**/*.spec.ts`, no Docker needed)

- `key-generator`: length is 7, every character is base62, and 10k samples produce no duplicates (sanity check).
- `ip-guard`: a table of IPv4/IPv6 addresses, private ranges vs public.
- `url-checker`: runs against an in-process `http.createServer` with `ALLOW_PRIVATE_TARGETS=true`, covering:
  200 → ok; 404 / 410 / 500 → rejected; 403 → ok; HEAD 405 → falls back to GET; timeout → rejected;
  redirect loop > 5 hops → rejected; redirect to a private IP rejected when the guard is on; unresolvable host → rejected.
- `shortener.service`: a key collision triggers a retry; retries running out → error; a failed check means nothing is saved.

**E2E tests** (`test/*.e2e-spec.ts`): real Redis via `@testcontainers/redis`, with `UrlChecker` stubbed, except
`target-safety.e2e-spec`, which uses the real check on targets that are rejected before any request is sent.

| Requirement                            | Test                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| POST takes `{url}` and returns the key | valid URL → `201`, body has `key` (7 base62 chars), `shortUrl`, `url`                 |
| URL must be valid                      | missing `url`, non-string, `ftp://`, `not a url`, extra field, malformed JSON → `400` |
| URL must be accessible                 | stub rejects → `422`, and nothing is written to Redis                                 |
| GET redirects to the Destination       | create, then GET → `302` with `Location` equal to the Destination                     |
| Unknown key → 404                      | random valid-format key → `404`; malformed key → `404`                                |
| Duplicate policy                       | same URL posted twice → two different keys, both redirect                             |

## 10. Edge cases and failure modes (checklist)

Audited in M5. Each item names the test that covers it.

- [x] Body is not JSON / wrong `Content-Type` → 400 (`shortener.e2e-spec`: malformed JSON, `text/plain`, JSON array, bare JSON string)
- [x] `url` has surrounding whitespace → trimmed (`shortener.e2e-spec`)
- [x] Non-ASCII hostnames (IDN) → accepted by `@IsUrl`, stored and echoed in punycode form (`new URL().href`) (`shortener.e2e-spec`)
- [x] Very long URL (> 2048) → 400 (`shortener.e2e-spec`)
- [x] URL pointing at 169.254.169.254 / 10.x → 422. `localhost` → 400 (no TLD, rejected by the DTO before the target check)
      (`target-safety.e2e-spec` with the real UrlChecker; `url-checker.service.spec`)
- [x] A Destination that is another Short URL (our own host) → 422 (`target-safety.e2e-spec`; `url-checker.service.spec`, also on redirect hops)
- [x] Destination is slow → 422 after 5s, the request does not hang (`url-checker.service.spec`, with a shorter `URL_CHECK_TIMEOUT_MS`)
- [x] Redis down at startup → app fails fast (`redis.module.spec`). Redis down at runtime → 503, the process doesn't crash (`redis-down.e2e-spec`)
- [x] Key collision → retry (`shortener.service.spec`: a stub generator repeats a stored Key; `shortener.e2e-spec`: real Redis `SET NX` refuses to overwrite)
- [x] GET with a path-traversal or other odd key → 404 from the regex, Redis never queried (`shortener.e2e-spec` spies on the repository; `shortener.service.spec`)
