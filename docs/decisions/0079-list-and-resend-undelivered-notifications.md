# 0079. List and resend notifications the Conductor gave up delivering

- **Status:** Proposed
- **Date:** 2026-12-21
- **Tags:** api, webhooks, audit, persistence, security, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

An integrator with the API key and an organisation admin in the panel can list every notification the Conductor stopped delivering and send each one again, as one signed attempt with the same event ID. This builds on [0078](0078-signed-outbound-notifications.md)'s signed outbox deliveries and brings back the audit action name 0078 deleted with the unreachable `WebhookService.resend`, now with a real caller.

1. **"Undelivered" is `ERROR` (D1).** A `client_webhook_outbox` row with `status = 'ERROR'`. Two things put a row there: the last of its five attempts failing (`finalizeFailedClaimFromSending`) and a stale `SENDING` lease expiring (`RetryService.expireStaleLeases`). Both are deliveries the Conductor has stopped trying. No status is added.
2. **Two new columns (D2).** Migration `0023` adds `event_id` (uuid, backfilled from `payload.event.id`, then `NOT NULL`, with the unique index `uq_client_webhook_outbox_event_id`) and `last_attempted_at` (timestamptz, nullable, backfilled from `updated_at` where `attempts > 0`), plus the partial index `idx_client_webhook_outbox_undelivered` on `(organization_id, last_attempted_at DESC, id) WHERE status = 'ERROR'`. `createPending` writes `event_id`; `claimPendingForDelivery` sets `last_attempted_at` to the database clock with the claim, so it is the attempt's start for first deliveries and resends alike.
3. **One attempt that never re-enters automatic retry (D3).** `HttpDeliveryService.resend` claims `ERROR → SENDING` with `attempts + 1` in one statement, sends through the unchanged `deliverHttp` (same `webhook-id`, fresh `webhook-timestamp`, signed as in 0078), and on success takes the existing `markDelivered` path. On failure `markResendFailed` returns the row to `ERROR` with `next_delivery_at = null`. A signing failure sent nothing, so, as on a first delivery (0078), it is audited with `reason: 'signing'` and `releaseResendClaimAfterSigningFailure` returns the row to `ERROR` with its attempt given back. It does not use `finalizeFailedClaimFromSending`, which would send a row with `attempts < max_attempts`, possible after a lease expiry, back into automatic retry. A lost claim returns `null`. The per-attempt `webhook.outbound_delivery_*` audit rows are kept, actor `engine`.
4. **Synchronous resend, bounded resend-all (D4).** The request makes the attempt itself and answers with its outcome. A failed delivery is `200` with `delivered: false`, because the request succeeded and the delivery did not. "Resend all" resends the 100 most recent `ERROR` rows of the organisation (`RESEND_ALL_LIMIT`, one page) with the concurrency of `WEBHOOK_OUTBOX_QUEUE_CONCURRENCY`, through `RetryService.runBoundedConcurrently` extracted to a shared helper in `src/webhook/`, and answers `{ attempted, delivered, stillUndelivered }`. Rows whose claim a concurrent resend won count as neither attempted nor delivered. Resend-all exists in the panel only. The cap bounds how long the request holds the connection: after an outage every attempt can take `CLIENT_WEBHOOK_TIMEOUT_MS`, and an uncapped run would outlive the HTTP timeouts in front of the engine; the admin repeats it for the rest.
5. **Addressed by event ID (D5).** A notification is identified by the ID the integrator already received in `webhook-id` and `X-Webhook-Event-Id`. The routes are `GET /v1/notifications/undelivered` and `POST /v1/notifications/undelivered/{eventId}/resend` with the API key, and `GET /v1/admin/notifications/undelivered`, `POST /v1/admin/notifications/undelivered/{eventId}/resend` and `POST /v1/admin/notifications/undelivered/resend` in the admin session. Admin routes act on the default organisation (0065); consumer routes act on the key's organisation. An unknown event ID, another organisation's notification, one already delivered and one being sent right now all answer `404 UNDELIVERED_NOTIFICATION_NOT_FOUND`.
6. **Admin only (D6).** A new permission resource `notification: ['read', 'resend']` is held by `admin` and not by `manager`; superadmins pass as everywhere. The story names an organisation admin only.
7. **Audited by who asked (D7).** The new family `webhook.outbound_resend_requested` (resource type `client_webhook_outbox`, resource id the outbox id) writes one row per notification resent, including each one in resend-all, in its own transaction after the attempt. The actor is the operator, the API key (`actorType` `api_key`, `actorId` the key id, `apiKeyName` in metadata, as 0075 does) or anonymous when consumer auth is off. Metadata allows only `eventId`, `eventType`, `onboardingId`, `delivered`, `apiKeyName` and `bulk`, never a payload, header or signature.
8. **Three acceptance criteria are deferred (D8).**
   - AC5 and AC6 concern events not sent because no general notification address is set. Story 4.11's address was never built: its branch shipped signing only, every delivery still goes to `CLIENT_WEBHOOK_BASE_URL`, and an empty base URL writes no outbox row, so there is nothing to list. They wait for that address.
   - AC11 asks for MCP tools. No MCP server exists in the repository; it arrives with Story 12.1 (0062, 0072). This story ships the HTTP routes such tools would wrap.

## Context

Story 4.17 asks that an integrator or admin can see which notifications never arrived and send them again. Today a notification that exhausted its five attempts sits in `ERROR` with no way to see it, and the integrator's only handle on it is the event ID they would have received in the header. A resend has to be the same event, so a receiver that deduplicates on `webhook-id` treats it as the first delivery it missed.

The product owner decided on 2026-12-17 that a resend is a single attempt, and the user decided on 2026-12-21 the deferrals above and that a resend is synchronous. Admin-only access and addressing by event ID are defaults chosen in planning that the story implies rather than states.

## Alternatives

| Option                                                        | Why not                                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Put an `ERROR` row back to `PENDING` for the retry worker     | The row would run the full five-attempt backoff again, and the caller learns nothing at once   |
| Resend through `finalizeFailedClaimFromSending`               | A row with `attempts < max_attempts` after a lease expiry would re-enter automatic retry       |
| Resend asynchronously and poll for the outcome                | The caller needs the result of its own request, and the panel reports "N of M delivered"       |
| Address a notification by its outbox row id                   | The integrator never sees it; the event ID is what `webhook-id` already carries                |
| Read the event ID from `payload` at query time                | A JSON path cannot carry the unique index that makes the lookup by event ID cheap and safe     |
| Add a status such as `UNDELIVERED`                            | `ERROR` already means the Conductor stopped trying, and a second status would drift from it    |
| Let managers resend                                           | The story names an organisation admin only; a resend sends customer data to the receiver again |
| Offer resend-all on the integrator API                        | The story asks for it in the panel only                                                        |
| Build the general notification address here to cover AC5, AC6 | It belongs to Story 4.11, which did not ship it                                                |
| Build MCP tools here to cover AC11                            | No MCP server exists to host them                                                              |

## Consequences

- A receiver gets the same `webhook-id` with a valid signature and a fresh `webhook-timestamp`, so verifying as in 0078 and deduplicating on `webhook-id` both keep working.
- A failed resend keeps the notification on the list with a new `last_attempted_at` and attempt count; only a person asking again tries it again.
- A resend request holds its connection open for the delivery's duration, and resend-all for at most 100 attempts run `WEBHOOK_OUTBOX_QUEUE_CONCURRENCY` at a time. More than 100 undelivered notifications take more than one "resend all".
- Two requests resending one notification make one attempt; the loser's claim returns zero rows and the loser answers `404`.
- Every resend leaves an audit row naming the operator or the API key, and no secret, payload or signature.
- Migration `0023` fails if an existing outbox row has no `payload.event.id`; the project is greenfield, so none is expected.
- Until the general notification address exists, a notification is only listed when a delivery to `CLIENT_WEBHOOK_BASE_URL` failed; events never enqueued are invisible here.
- Reversing this means removing the routes, the `notification` permission, the audit family, the helper extraction and migration `0023`'s columns and indexes. Audit rows already written stay.
