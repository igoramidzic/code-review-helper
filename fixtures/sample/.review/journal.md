# Review journal

## [R1] request | 2026-11-02T08:41Z | Switch shipment status updates to carrier webhooks

> NorthPost is turning off the tracking API we poll on 15 January. They offer webhooks instead.
> Switch our shipment status updates over to their webhooks. The customer shipments page must keep
> showing the current status. Their docs: every delivery is signed with HMAC-SHA256 over
> "<timestamp>.<body>" using a shared secret, header X-Carrier-Signature: t=...,v1=...

## [D1] decision | 2026-11-02T08:55Z | Verify signatures over the raw request body, with a 5-minute window

- Chosen: read the body with `express.raw()` on the webhook route only, recompute the HMAC over `"<t>." + raw bytes`, compare with `timingSafeEqual`, and reject timestamps more than 300 seconds from now.
- Alternatives: verify over `JSON.stringify(req.body)`; skip the timestamp check.
- Why: re-serialised JSON is not byte-identical to what the carrier signed (key order, whitespace, unicode escapes), so signatures would fail at random. The timestamp check limits replay of a captured delivery.
- Files: api/src/routes/webhooks.ts, api/src/app.ts

## [X1] dead-end | 2026-11-02T09:05Z | express.json({ verify }) to keep a copy of the raw body

- Tried: keeping the global `express.json()` and using its `verify` callback to stash `req.rawBody`.
- Abandoned because: it keeps a second copy of every request body on every route, and the webhook route still has to be exempted from the 100kb JSON error handling. Mounting the webhook router before the JSON parser is simpler and local.

## [C1] change | 2026-11-02T09:20Z | Deliveries can arrive more than once and out of order

- Trigger: user pasted the carrier's delivery guarantees: "at-least-once, retried for 24 hours on any non-2xx response, ordering not guaranteed".
- Change: handling must be idempotent and must not let an older event overwrite a newer status.

## [D2] decision | 2026-11-02T09:31Z | Idempotency through a unique constraint, not a cache

- Chosen: store every accepted event in `shipment_events` with `UNIQUE (carrier, event_id)` and `INSERT ... ON CONFLICT DO NOTHING`; update the shipment only when the insert happened and the event is newer than `status_updated_at`. Both statements run in one transaction.
- Alternatives: remember seen event ids in Redis with a 24h TTL; compare against the shipment's current status only.
- Why: there is no Redis in this stack, and the database constraint stays correct across restarts and multiple API tasks. The events table also gives support an audit trail.
- Files: db/migrations/002_shipment_events.sql, api/src/routes/webhooks.ts

## [C2] change | 2026-11-02T09:48Z | No websockets for the customer page

- Trigger: I proposed pushing status changes to the browser over a websocket; the user answered "no new infrastructure, polling from the page is fine".
- Change: the web page polls the existing shipments endpoint instead.

## [D3] decision | 2026-11-02T09:55Z | Poll every 15 seconds with a "since" filter

- Chosen: `GET /shipments?since=<iso>` returns only rows whose status changed after that instant; the page polls it every 15 s and merges the rows in.
- Alternatives: refetch the full list every time; server-sent events.
- Why: the full list is up to 100 rows per customer per poll; with `since` the usual answer is an empty array. SSE was ruled out by C2.
- Files: api/src/routes/shipments.ts, web/src/useShipments.ts, web/src/api.ts, db/migrations/002_shipment_events.sql

## [D4] decision | 2026-11-02T10:10Z | Remove the polling route instead of keeping it as a fallback

- Chosen: delete `routes/legacy-status.ts`, its mount, and the `CARRIER_API_BASE` setting.
- Alternatives: keep it behind a flag until January.
- Why: the endpoint it calls disappears on 15 January anyway, and two writers for `shipments.status` would defeat the "only move forward" rule in the webhook handler.
- Files: api/src/routes/legacy-status.ts, api/src/app.ts, api/src/config.ts, infra/main.tf

## [K1] risk | 2026-11-02T10:25Z | The webhook handler itself has no test

- Kind: todo
- Detail: only `verifySignature` is unit-tested. The handler (transaction, ON CONFLICT, forward-only update) needs Postgres. I added `supertest` for an integration test but did not write it.
- Files: api/test/webhooks.test.ts, api/package.json

## [K2] risk | 2026-11-02T10:27Z | CREATE INDEX CONCURRENTLY inside the migration file

- Kind: risk
- Detail: Postgres refuses `CREATE INDEX CONCURRENTLY` inside a transaction block. I could not find how the migration runner executes files; if it wraps each file in a transaction, 002 fails on the last statement.
- Files: db/migrations/002_shipment_events.sql

## [K3] risk | 2026-11-02T10:28Z | One shared secret for every carrier

- Kind: shortcut
- Detail: the route is `/webhooks/:carrier` but all carriers are verified with the same `WEBHOOK_SECRET`. Fine while NorthPost is the only one; a second carrier needs a secret per carrier.
- Files: api/src/config.ts, api/src/routes/webhooks.ts

## [K4] risk | 2026-11-02T10:30Z | The cron job that called the polling route is not in this repository

- Kind: todo
- Detail: the five-minute cron that POSTs to `/legacy/status/refresh/:id` lives in the ops repository and must be removed there, or it will log 404s.

## [M1] map | 2026-11-02T10:32Z | Receive and store webhooks

- Files: api/src/routes/webhooks.ts, api/src/app.ts, api/src/config.ts, db/migrations/002_shipment_events.sql

## [M2] map | 2026-11-02T10:32Z | Keep the customer page current

- Files: api/src/routes/shipments.ts, web/src/useShipments.ts, web/src/api.ts, web/src/ShipmentList.tsx

## [M3] map | 2026-11-02T10:32Z | Remove polling, deploy the secret, test

- Files: api/src/routes/legacy-status.ts, infra/main.tf, .github/workflows/ci.yml, api/test/webhooks.test.ts
