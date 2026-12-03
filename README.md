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

| Env var                 | Default                  | Purpose                                                                              |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| `PORT`                  | `3000`                   | HTTP port                                                                            |
| `BASE_URL`              | `http://localhost:3000`  | Used to build `shortUrl`, and to reject links to the service itself                  |
| `REDIS_URL`             | `redis://localhost:6379` | Redis connection                                                                     |
| `URL_CHECK_TIMEOUT_MS`  | `5000`                   | Time limit for the accessibility check, redirects included                           |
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

| Status | When                                                                                                                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201`  | Link created                                                                                                                                                                            |
| `302`  | Redirect to the Destination                                                                                                                                                             |
| `400`  | Body isn't a JSON object, `url` missing or not a string, extra fields, not `http(s)`, no TLD (e.g. `localhost`), over 2048 chars, embedded credentials                                  |
| `404`  | Unknown Key, or a Key that isn't 7 base62 characters (rejected without a Redis lookup)                                                                                                  |
| `422`  | Well-formed but not Accessible (`404`/`410`/`5xx`, DNS failure, timeout, more than 5 redirects), or the URL or any redirect hop points at a private/internal address or at this service |
| `503`  | Redis is unavailable (the process keeps running and recovers when Redis returns)                                                                                                        |
| `500`  | Key generation ran out of retries (practically never happens, see DESIGN.md §4.2)                                                                                                       |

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
  re-run on every hop, and a single 5s deadline. `401`/`403`/`429` count as Accessible; `404`/`410`/`5xx`/network errors
  do not (see Assumptions).
- **SSRF guard** (§5 step 2): the host is resolved and rejected if _any_ address is loopback, private, link-local
  (incl. `169.254.169.254`), CGNAT, multicast or IPv6 ULA. Links to the service's own host are rejected too.
- **Storage:** one Redis string per Link (`link:{key}` → `{ url, createdAt }` JSON), with AOF on (§6).
  Storage and the accessibility check sit behind DI tokens, so tests can swap them.

## Accepted tradeoffs

Most tradeoffs follow from the Assumptions below (checked once at creation, submitted URL stored, `401`/`403`/`429`
accepted, one hostname, no auth or rate limiting, Redis as the only store). Two more:

- DNS rebinding is possible between the check and the fetch. The impact is small, because the service only
  fetches at creation, never on redirect.
- Default Nest error body (`{ statusCode, message, error }`), with no custom error codes.

The full list, with how each would be fixed, is in
[FUTURE_IMPROVEMENTS.md §6](docs/FUTURE_IMPROVEMENTS.md#6-known-tradeoffs-accepted-in-phase-1).

## Assumptions

Where the brief was silent or ambiguous, I made these calls. Each one is easy to reverse if the team sees it differently.

- **Each POST is a separate placement.** The brief doesn't say what should happen when a URL is shortened twice.
  I assumed the same post is shared at several locations, each with its own QR code, so every POST gets a new Key.
  That keeps per-location tracking possible. Deduplicating instead would be a lookup before the save in
  `ShortenerService.shorten`.
- **"Accessible" means the server answers, not that a person could see the page.** Instagram, Facebook and others
  often answer server-side requests with `401`/`403`/`429` (login walls, bot blocks), even when the post is
  public. I assumed those responses mean the post exists. Only `404`, `410`, `5xx` and network failures count
  as inaccessible.
- **"Accessible" only has to be true at creation.** I check once, when the Link is created, not on every
  redirect. Checking on redirect would slow every QR scan and make the redirect depend on a third-party site.
- **The submitted URL is the one to keep.** If it redirects (e.g. `http` → `https`, or a tracking redirect), I store
  what the marketer submitted, not where it ends up. The site owner can then move the page without breaking our Link.
- **Destinations are public web pages.** Only `http(s)` URLs with a real domain are accepted. `localhost`,
  intranet hosts and addresses that resolve to private networks are rejected. A marketing link printed in a
  shopping mall has to work from a visitor's phone, and blocking private addresses also stops the
  accessibility check from being used to probe our own network.
- **2048 characters is long enough.** This is the common practical limit for URLs in browsers and QR tools.
  Longer URLs also make denser QR codes that are harder to scan.
- **A slow site has 5 seconds and 5 redirects.** These limits are long enough for social sites and short
  enough that a marketer isn't left waiting. Both can be changed through config (`URL_CHECK_TIMEOUT_MS`) or a constant.
- **The service has one public hostname.** `shortUrl` is built from `BASE_URL`, and a Destination on that host is
  rejected so a Short URL can't point at another Short URL. A second domain or a raw IP alias would need extra config.
- **Callers are trusted internal users.** The brief makes authentication optional. I also assumed the
  creation endpoint isn't exposed to the public, so there is no rate limiting. In production, `POST` should
  sit behind auth because it makes outbound requests.
- **Losing data is acceptable in the prototype, but not after launch.** Redis with AOF survives restarts but is
  not a system of record. Once QR codes are printed, a lost Link is a broken poster, so production needs a durable store.

## Evaluation

### Time spent

About **6.75 hours** in total, over two sessions.

| Part                                              | Time   |
| ------------------------------------------------- | ------ |
| Reading the brief, design and milestone plan (M0) | 2 h    |
| Foundation: config, Redis, test harness (M1)      | 0.25 h |
| Shorten + redirect endpoints (M2)                 | 1 h    |
| Target safety and reachability checks (M3–M4)     | 1 h    |
| Edge-case audit, README and docs (M5)             | 0.75 h |
| Final doc pass: deduplication and reorganisation  | 1.75 h |

Claude wrote the code for each milestone, and I reviewed it until I understood it. For M0–M2, Claude committed
as soon as it finished writing, so those commits are close together and my review shows up as later fixup
commits. From M3 on, I committed each milestone myself after reviewing it.

### Challenges

- **Defining "accessible" for social media links.** The obvious check (an HTTP request expecting `200`) rejects
  most Instagram and Facebook posts, which block server-side requests. Some servers also don't support `HEAD`.
  I wrote down a table of which statuses count as accessible (DESIGN.md §5) and fall back from `HEAD` to `GET`.
- **The accessibility check is a server-side request forgery (SSRF) risk.** Fetching any URL a user submits lets
  them make the server call internal addresses. A public URL can also redirect to one. So I follow redirects by
  hand and re-check every hop against the private-address list. Node's DNS lookups can't be cancelled, so they
  race against the overall deadline instead.

### What I'd do differently

- **Timebox the safety checks.** The SSRF and reachability work (M3–M4) took the most time to understand. It's the right
  depth for "accessible", but I could've included them as future improvements.
- **Write this evaluation as I go** instead of at the end, so the time breakdown is accurate.
- Start from my own knowledge of designing URL shorteners and work upwards with Claude instead of comparing their implementations at the end.

### What I'd improve with more time

See [FUTURE_IMPROVEMENTS.md](docs/FUTURE_IMPROVEMENTS.md).
