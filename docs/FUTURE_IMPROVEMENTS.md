# Future Improvements

Not in scope for phase 1. Each section explains how the current design leaves room for it.
Core design: [DESIGN.md](./DESIGN.md).

## 1. Next phase: visit tracking and physical-referrer BI

The business questions are: _How did someone reach the post?_ and _Which physical locations drive traffic?_

### 1.1 Attribute links to a location

The core design already creates a new key on every POST, so each QR code can get its own key. Next steps:

- Extend `POST /shorten_url/` with optional metadata: `{ url, location?, campaign?, channel? }`
  (e.g. `location: "mid-valley-L2-entrance"`, `channel: "qr" | "instagram-bio"`). Store it in the `link:{key}` JSON.
- Optionally append UTM parameters (`utm_source=qr&utm_medium=offline&utm_campaign=…`) to the destination on redirect,
  so the destination's own analytics (GA, Meta) also see where the visitor came from.
- A `GET /qr/:key` endpoint that returns a PNG/SVG QR code for the short URL.

### 1.2 Record visits without slowing the redirect

On `GET /shorten_url/:key`, after the `302` is sent, record the visit without waiting for it (`setImmediate` / a
queue). A tracking failure must **never** break or delay a redirect.

| Redis key                       | Type        | Purpose                                                                                            |
| ------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- |
| `stats:{key}:visits`            | String/INCR | Total Visits                                                                                       |
| `stats:{key}:visits:{yyyymmdd}` | String/INCR | Daily time series                                                                                  |
| `stats:{key}:uv`                | HyperLogLog | Approximate unique visitors (PFADD/PFCOUNT, ~12KB per key, 0.81% error)                            |
| `events` stream                 | Stream/XADD | Raw events `{key, ts, ua, country, referer, visitorHash}` for later batch loading into a warehouse |

- **Visitor identity:** `sha256(ip + userAgent + dailySalt)`, so raw IPs are never stored (privacy and Malaysia's PDPA).
  A first-party cookie gives better accuracy for repeat visits from the same browser.
- **Bot filtering:** don't count link-preview crawlers (WhatsApp, Slack, facebookexternalhit, Twitterbot) or HEAD
  requests. Otherwise sharing a link in chat inflates its counts.
- Enrich with country/city from IP (MaxMind GeoLite2), device type from the User-Agent, and the `Referer` header
  (usually empty for QR scans, which is itself useful: it suggests a physical source).
- `GET /shorten_url/:key/stats` returns the totals, unique visitors and a daily series. Later, a dashboard groups by `location`.

## 2. Storage and scaling

Phase 1 has no traffic target, so none of this was built. These areas follow the
[Hello Interview Bitly breakdown](https://www.hellointerview.com/learn/system-design/problem-breakdowns/bitly),
which designs for 1B Links and 100M daily users with far more reads than writes (it assumes ~1000 Visits per Link
created). Each item notes where our requirements change their approach.

### 2.1 Storage: a durable source of truth

- Move Links to Postgres: `links(key PRIMARY KEY, destination, created_at, metadata JSONB)`. The primary key gives an
  indexed lookup and enforces uniqueness, so `INSERT … ON CONFLICT (key) DO NOTHING` replaces `SET NX` and the
  retry loop stays the same.
- Sizing: ~500 bytes per Link, so 1B Links ≈ 500 GB, which still fits one Postgres instance. Add a replica for failover
  and backups stored separately. Shard by Key only if one instance runs out of room.
- Redis stays for the cache (§2.2) and the tracking counters (§1.2).
- Why not now: the requirements allow in-memory storage, and Redis with AOF already survives restarts. Printed QR codes
  are the reason to move: a lost Link can't be reprinted.

### 2.2 Caching

- Cache-aside on redirect: read `link:{key}` from Redis. On a miss, read Postgres and write the result back to Redis with a TTL.
  Reads far outnumber writes, so most redirects never reach Postgres.
- Run Redis with `maxmemory-policy allkeys-lru`, so popular Links stay in memory and old ones fall out.
- Invalidate on change: editing or disabling a Link (§3) must `DEL link:{key}`. If expiry is added, the cache TTL must not
  outlive the Link.
- Optionally cache "not found" briefly, so guessed Keys don't each hit Postgres.

### 2.3 CDN and edge redirects

- Hello Interview serves popular redirects from a CDN, so most requests never reach the origin.
- **Our requirements conflict with this.** Tracking needs every Visit to reach us, which is why redirects send
  `Cache-Control: no-store`. A plain CDN cache would hide Visits.
- What would work: an edge function (e.g. Cloudflare Workers with a key-value store) that does the lookup **and** records
  the Visit at the edge, then sends the events on to the `events` stream. Worth it only once global latency matters,
  since it adds a second copy of the redirect logic and the data.

### 2.4 Separate redirect and shorten services

- Split into a redirect service (`GET`) and a shorten service (`POST`), each scaled on its own. Same codebase, two
  deployments.
- This matters more for us than for Hello Interview: Shorten runs the Accessible check, which can take up to 5s per
  request. Without a split, a burst of slow Shorten requests could tie up the instances that serve redirects.

### 2.5 Horizontal scaling

- The app holds no state, so it scales by adding instances behind a load balancer.
- Hello Interview needs a shared Redis counter (handed out in batches) so instances never issue the same Key. Random Keys
  with `SET NX` need no coordination between instances, so we skip that piece.
- Redis then becomes the limit: add read replicas, with Sentinel or Redis Cluster for automatic failover.

### 2.6 Multiple regions

- Hello Interview gives each region its own counter range, so regions never issue the same Key.
- With random Keys, `SET NX` is only unique within one store, so two regions writing locally could issue the same Key.
  Options:
  - **One write region** (simplest): Shorten is rare and already slow, so routing it to one region costs little.
    Redirects read from replicas and caches in each region.
  - **Region-local writes**: give each region its own first Key character. This changes the Key format, so the old
    format must still be accepted ([DESIGN.md §4.2](./DESIGN.md#42-collision-handling)).

## 3. Reliability and data

- **Re-check destinations:** a periodic job re-runs the accessibility check and alerts the link owner when a printed
  QR code's destination has died (e.g. a deleted Instagram post).
- **Link management:** edit the destination (possible because we use 302), disable a link, optional expiry/TTL,
  custom vanity aliases (`/shorten_url/cny-sale`).

## 4. Security and abuse

- Rate-limit creation (`@nestjs/throttler`, per IP) and add authentication for the creation endpoint
  (link owners only). Redirects stay public.
- Check destinations against a malware/phishing list (Google Safe Browsing). Open shorteners get abused for phishing.
- Harden the SSRF guard against DNS rebinding: pin the IP that was checked and connect to it directly,
  using a custom `undici` dispatcher `lookup`.
- Detect aliases of our own host (raw IP, other DNS names) when rejecting self-links. Phase 1 compares hostnames only.

## 5. Operations

- Health/readiness endpoints (`@nestjs/terminus`, including a Redis ping), structured logs (pino), and request IDs.
- Metrics: redirect latency, rate of 404s, accessibility-check failure reasons.
- A Dockerfile for the app and a CI pipeline (lint, unit, e2e with Testcontainers).
- Horizontal scaling: see §2.5.

## 6. Known tradeoffs accepted in phase 1

This is the single list of accepted tradeoffs. DESIGN.md and README.md link here.

- Accessibility is checked **once**, at creation. A Destination that dies later still redirects (fix: §3, re-check destinations).
- The submitted Destination is stored, not the end of its redirect chain.
- `401/403/429` responses count as Accessible (social platforms block bots). A hostile site could therefore pass the check.
- DNS rebinding is possible between the check and the fetch. The impact is small, because the service only fetches
  at creation, never on redirect (fix: §4, pin the checked IP).
- Self-link detection compares hostnames only. Aliases of our host (e.g. its raw IP) are not detected (fix: §4).
- Redis with AOF is the only store. Fine for a prototype, but printed QR codes deserve a durable database (fix: §2.1).
- 7-character random Keys mean a retry is needed on collision (practically never). Keys are not human-memorable.
- Default Nest error envelope (`{ statusCode, message, error }`). No custom error codes for clients to branch on.
- No authentication or rate limiting on creation (fix: §4).
