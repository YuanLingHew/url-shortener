# Requirements

A URL shortener built to practise system design: key generation, validation, storage, redirects, and
designing for future analytics.

## Motivating scenario

A team wants to share social media posts and web pages, some of them as QR codes placed at physical
locations (e.g. shopping malls). They would eventually like to know:

- How did someone get to the post or URL?
- Which physical locations are driving traffic?

The service creates unique, trackable short URLs that act as a proxy to the original URL.
Phase 1 covers shortening and redirects only. Tracking is future work (see [FUTURE_IMPROVEMENTS.md](./FUTURE_IMPROVEMENTS.md)).

## Phase 1: core requirements

### `POST /shorten_url/`

- The request body is JSON with `url` as the key and the original URL as the value.
- The response includes the key for the original URL (the shape is a design decision, see DESIGN.md §3.1).
- The original URL must be **valid** and **accessible**.

### `GET /shorten_url/<key>`

- Redirects to the original URL (the status code is a design decision, see DESIGN.md §3.2).
- Returns `404` if the key does not exist.

### Tests

- Automated tests verify every requirement above.

## Constraints and non-requirements

- Data may be stored in memory. This project uses Redis.
- No authentication or authorisation.
- Any unique-ID approach to key generation is acceptable.

## Next phase: tracking

Track unique visits to each short URL, plus any other data useful for analytics (location, channel, time).
