# Future Improvements

Not in scope for phase 1. Each section explains how the current design leaves room for it.
Core design: [DESIGN.md](./DESIGN.md).

## 1. Next phase: visit tracking and physical-referrer BI

The business questions are: *How did someone reach the post?* and *Which physical locations drive traffic?*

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

| Redis key                          | Type        | Purpose                                         |
| ---------------------------------- | ----------- | ----------------------------------------------- |
| `stats:{key}:visits`               | String/INCR | Total Visits                                    |
| `stats:{key}:visits:{yyyymmdd}`    | String/INCR | Daily time series                               |
| `stats:{key}:uv`                   | HyperLogLog | Approximate unique visitors (PFADD/PFCOUNT, ~12KB per key, 0.81% error) |
| `events` stream                    | Stream/XADD | Raw events `{key, ts, ua, country, referer, visitorHash}` for later batch loading into a warehouse |

- **Visitor identity:** `sha256(ip + userAgent + dailySalt)`, so raw IPs are never stored (privacy and Malaysia's PDPA).
  A first-party cookie gives better accuracy for repeat visits from the same browser.
- **Bot filtering:** don't count link-preview crawlers (WhatsApp, Slack, facebookexternalhit, Twitterbot) or HEAD
  requests. Otherwise sharing a link in chat inflates its counts.
- Enrich with country/city from IP (MaxMind GeoLite2), device type from the User-Agent, and the `Referer` header
  (usually empty for QR scans, which is itself useful: it suggests a physical source).
- `GET /shorten_url/:key/stats` returns the totals, unique visitors and a daily series. Later, a dashboard groups by `location`.

## 2. Reliability and data

- **Durable source of truth:** move links to Postgres and keep Redis as a read-through cache. AOF Redis is acceptable
  for a prototype, but printed QR codes need storage that won't lose links.
- **Re-check destinations:** a periodic job re-runs the accessibility check and alerts the link owner when a printed
  QR code's destination has died (e.g. a deleted Instagram post).
- **Link management:** edit the destination (possible because we use 302), disable a link, optional expiry/TTL,
  custom vanity aliases (`/shorten_url/cny-sale`).

## 3. Security and abuse

- Rate-limit creation (`@nestjs/throttler`, per IP) and add authentication for the creation endpoint
  (link owners only). Redirects stay public.
- Check destinations against a malware/phishing list (Google Safe Browsing). Open shorteners get abused for phishing.
- Harden the SSRF guard against DNS rebinding: pin the IP that was checked and connect to it directly,
  using a custom `undici` dispatcher `lookup`.
- Detect aliases of our own host (raw IP, other DNS names) when rejecting self-links. Phase 1 compares hostnames only.
- Lengthening keys: accept both lengths (`{7,8}`) so existing printed QR codes keep working.

## 4. Operations

- Health/readiness endpoints (`@nestjs/terminus`, including a Redis ping), structured logs (pino), and request IDs.
- Metrics: redirect latency, rate of 404s, accessibility-check failure reasons.
- A Dockerfile for the app and a CI pipeline (lint, unit, e2e with Testcontainers).
- Horizontal scaling: the app is stateless and random keys need no coordination, so it scales by adding
  replicas behind a load balancer. Redis becomes the bottleneck → replicas for reads / Redis Cluster.

## 5. Known tradeoffs accepted in phase 1

- The accessibility check runs once, when the link is created.
- `401/403/429` responses count as accessible (social platforms block bots). A hostile site could therefore pass the check.
- 7-character random keys mean a retry is needed on collision (practically never). Keys are not human-memorable.
- Default Nest error envelope. No custom error codes for clients to branch on.
