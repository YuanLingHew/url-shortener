# URL Shortener

A small URL shortener, built to practise system design. `POST /shorten_url/` turns a long Destination into a
7-character Key and Short URL, and `GET /shorten_url/:key` redirects to it. Destinations are checked before they
are saved: they must be well-formed, must not point at private or internal addresses, and must be Accessible.

The motivating scenario is sharing social media posts as QR codes at physical locations, then tracking which
locations drive traffic. Phase 1 (this repo) covers shortening and redirects. Tracking is the next phase.

- Requirements: [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)
- Design and decisions: [docs/DESIGN.md](docs/DESIGN.md)
- What's next and accepted tradeoffs: [docs/FUTURE_IMPROVEMENTS.md](docs/FUTURE_IMPROVEMENTS.md)
- Terms used in code and docs: [docs/GLOSSARY.md](docs/GLOSSARY.md)

**Stack:** NestJS 12 + TypeScript (ESM), Redis (`ioredis`), `class-validator`, Vitest + Supertest + Testcontainers.

## Running it

**Prerequisites:** Node.js 20.19+ or 22.12+ (developed on 26), npm, and Docker (for Redis and the e2e tests).

```bash
npm install
cp .env.example .env          # optional: the defaults below are used when .env is missing
docker compose up -d redis    # Redis on localhost:6379, with AOF persistence so links survive a restart
npm run start:dev             # http://localhost:3000, restarts on file changes
```

The app checks its config and connects to Redis at startup. If either fails, it exits with an error and does not
start in a broken state.

### Configuration

| Env var                 | Default                  | Purpose                                                            |
| ----------------------- | ------------------------ | ------------------------------------------------------------------ |
| `PORT`                  | `3000`                   | HTTP port                                                          |
| `BASE_URL`              | `http://localhost:3000`  | Used to build `shortUrl`, and to reject links to the service itself |
| `REDIS_URL`             | `redis://localhost:6379` | Redis connection                                                   |
| `URL_CHECK_TIMEOUT_MS`  | `5000`                   | Time limit for the accessibility check, redirects included        |
| `ALLOW_PRIVATE_TARGETS` | `false`                  | **Tests only.** Turns off the private-address guard. Never enable it in a deployment |

## API

### `POST /shorten_url/`

```bash
curl -i -X POST http://localhost:3000/shorten_url/ \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/"}'
```

```http
HTTP/1.1 201 Created

{"key":"aB3xY9z","shortUrl":"http://localhost:3000/shorten_url/aB3xY9z","url":"https://example.com/"}
```

Every POST creates a **new** Key, even for a Destination that is already stored, because each QR code location
needs its own Key for tracking. `url` echoes the normalised Destination that was stored (lowercase host,
punycode for non-ASCII domains, trailing slash on a bare origin).

### `GET /shorten_url/:key`

```bash
KEY=$(curl -s -X POST http://localhost:3000/shorten_url/ \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/"}' | sed -E 's/.*"key":"([^"]+)".*/\1/')
curl -i http://localhost:3000/shorten_url/$KEY
```

```http
HTTP/1.1 302 Found
Location: https://example.com/
Cache-Control: no-store
```

Or open the `shortUrl` in a browser.

### Status codes

| Status | When                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| `201`  | Link created                                                                                                   |
| `302`  | Redirect to the Destination                                                                                    |
| `400`  | Body isn't a JSON object, `url` missing or not a string, extra fields, not `http(s)`, no TLD (e.g. `localhost`), over 2048 chars, embedded credentials |
| `404`  | Unknown Key, or a Key that isn't 7 base62 characters (rejected without a Redis lookup)                         |
| `422`  | Well-formed but not Accessible (`404`/`410`/`5xx`, DNS failure, timeout, more than 5 redirects), or the URL or any redirect hop points at a private/internal address or at this service |
| `503`  | Redis is unavailable (the process keeps running and recovers when Redis returns)                               |

Some failure cases to try:

```bash
# 400: no TLD, rejected by input validation
curl -i -X POST http://localhost:3000/shorten_url/ -H 'Content-Type: application/json' -d '{"url": "http://localhost:6379"}'

# 422: cloud metadata address, rejected by the SSRF guard
curl -i -X POST http://localhost:3000/shorten_url/ -H 'Content-Type: application/json' -d '{"url": "http://169.254.169.254/"}'

# 422: the Destination answers 404
curl -i -X POST http://localhost:3000/shorten_url/ -H 'Content-Type: application/json' -d '{"url": "https://example.com/this-page-does-not-exist"}'

# 404: unknown Key
curl -i http://localhost:3000/shorten_url/zzzzzzz
```

## Tests

```bash
npm test            # unit tests, no Docker needed
npm run test:e2e    # e2e tests; Docker must be running (each file starts its own Redis container)
npm run lint        # oxlint, type-aware
npm run format      # prettier
```

No test calls the public internet. Unit tests for the accessibility check run against an in-process HTTP server
with a fake DNS resolver. E2E tests use a real Redis via Testcontainers and stub the accessibility check, except
`target-safety.e2e-spec.ts`, which uses the real check on targets that are rejected before any request leaves
the machine. DESIGN.md §9 maps each requirement to its test, and §10 lists the edge cases and the tests that cover them.

## Key decisions

Details and reasons are in [DESIGN.md](docs/DESIGN.md).

- **Response envelope** `201 { key, shortUrl, url }`. `shortUrl` comes from `BASE_URL`, never from the `Host`
  header, so a spoofed header can't change it (§3.1).
- **Keys:** 7 random base62 characters from `crypto.randomInt` (62⁷ ≈ 3.5 × 10¹²). They can't be guessed or
  enumerated, and need no shared counter. Saved with `SET link:{key} <json> NX`, retrying up to 5 times on a
  collision (§4).
- **`302` + `Cache-Control: no-store`**, not `301`: browsers cache a `301`, so later Visits would skip the
  service and could never be tracked, and the Destination could never change (§3.2).
- **Accessibility check** (§5): HEAD with GET fallback, redirects followed by hand (≤ 5 hops) with the SSRF guard
  re-run on every hop, and a single 5s deadline. `401`/`403`/`429` count as Accessible, because social platforms
  return them to server-side requests. `404`/`410`/`5xx`/network errors do not.
- **SSRF guard** (§5 step 2): the host is resolved and rejected if *any* address is loopback, private, link-local
  (incl. `169.254.169.254`), CGNAT, multicast or IPv6 ULA. Links to the service's own host are rejected too.
- **Storage:** one Redis string per Link (`link:{key}` → `{ url, createdAt }` JSON), with AOF on (§6).
  Storage and the accessibility check sit behind DI tokens, so tests can swap them.

## Accepted tradeoffs

Also in [FUTURE_IMPROVEMENTS.md §5](docs/FUTURE_IMPROVEMENTS.md#5-known-tradeoffs-accepted-in-phase-1).

- Accessibility is checked **once**, at creation. A Destination that dies later still redirects.
- The submitted Destination is stored, not the end of its redirect chain.
- `401`/`403`/`429` pass the check, so a hostile site could pass it on purpose.
- DNS rebinding is possible between the check and the fetch. The impact is small, because the service only
  fetches at creation, never on redirect.
- Self-link detection compares hostnames only. Aliases of our host (e.g. its raw IP) are not detected.
- Redis with AOF is the only store. Fine for a prototype, but printed QR codes deserve a durable database.
- Default Nest error body (`{ statusCode, message, error }`), with no custom error codes.
- No authentication or rate limiting (out of scope for phase 1).

## What's left

See [FUTURE_IMPROVEMENTS.md](docs/FUTURE_IMPROVEMENTS.md). In short:

1. **Tracking (next phase):** per-Link Location/Channel metadata, async Visit counters and HyperLogLog unique
   visitors in Redis, an events stream, a stats endpoint, and a QR code endpoint.
2. **Reliability:** Postgres as source of truth with Redis as cache, periodic re-checks of Destinations, link editing/expiry.
3. **Security:** rate limiting and auth for creation, malware/phishing lists, IP pinning against DNS rebinding.
4. **Operations:** health checks, structured logs, metrics, a Dockerfile and CI.
