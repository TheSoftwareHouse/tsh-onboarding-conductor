# 0080. General notification address for events no workflow triggered

- **Status:** Proposed
- **Date:** 2026-12-23
- **Tags:** api, webhooks, audit, persistence, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

An event that no workflow triggered is sent to the organisation's general notification address. When no address is set, the Conductor keeps the event as an unsent notification, and it appears on the undelivered list of [0079](0079-list-and-resend-undelivered-notifications.md). This covers Story 4.17 criteria 5 and 6 and builds only the part of Story 4.11 they need.

1. **The address is an organisation setting (D1).** Migration `0024` adds `organization_settings.general_notification_url` (`TEXT`, nullable, `CHECK` that a non-null value is not blank). No row or `NULL` means no address is set. `PATCH /v1/admin/organization/settings` becomes a partial update: `localRecord` and `generalNotificationUrl` are both optional, at least one is required, and `null` clears the address. Each setting that changes writes its own `organization.settings_changed` row (`{ setting, from, to }`). `settings:read` reads it and `settings:write` changes it, as for the other settings (0065). The URL is not a secret.
2. **One URL rule for every customer-facing URL (D2).** The address follows the rules `http_customer_data` already applies: absolute `http:` or `https:`, no username or password, no fragment, and `https:` only when `NODE_ENV=production`. The settings service also rejects an address containing any whitespace, without trimming it; the shared function does not, so the connector is unchanged. The connector's private `parseUrl` moves to one shared function that the connector and the settings service both call. A bad address answers `400 INVALID_NOTIFICATION_ADDRESS`.
3. **The event type is `business.stakeholders_updated` (D3).** It is engine-local, written in the engine's dotted style, and is not a workflow event in `@tsh/ddl-schema`. `WebhookEventPayload` becomes a union discriminated on `event.type`; the new arm is `{ version: 1, event: { id, type, occurredAt }, business: { id } }`. Story 10.5 will produce the event and may add fields. Nothing emits it yet.
4. **An unsent event is an `ERROR` row with `endpoint_url IS NULL` (D4).** It has `attempts = 0`, no `last_attempted_at` and no `next_delivery_at`. No status is added, so "undelivered is `ERROR`" (0079 D1) still holds. Migration `0024` drops `NOT NULL` from `client_webhook_outbox.onboarding_id` and `endpoint_url`, adds the new event type to the event-type `CHECK`, and adds two `CHECK`s that keep the loosened columns honest: an `onboarding.*` event must have an `onboarding_id`, and a row without an endpoint must be an untouched `ERROR` row.
5. **`WebhookService.notifyOrganization` is the one entry point (D5).** Producer stories call `notifyOrganization(organizationId, payload)`. With an address set, it reuses `persistAndEnqueue` with that address as the endpoint: a `PENDING` row and a `webhook.outbound_intent_created` audit row in one transaction, then the queue is woken, and the worker delivers and retries it signed like any onboarding event. With none set, `WebhookRepository.createUnsent` writes the unsent row and a `webhook.outbound_notification_unsent` audit row (metadata `{ eventType, reason: 'no_general_notification_address' }`) in one transaction, and the queue is not woken. Like `persistAndEnqueue`, it swallows its own failures, so a notification never fails the work that triggered it.
6. **The list marks unsent rows (D6).** `UndeliveredNotificationResponseDto` gains `reason: 'delivery_failed' | 'no_address'`, derived from `endpointUrl === null`. `record` becomes `{ type: 'onboarding' | 'business'; id }`, derived from the payload arm. `lastAttemptedAt` is `null` for an unsent row. The order is unchanged, so unsent rows follow the failed ones.
7. **A resend uses the address current at resend time (D7).** `claimUndeliveredForResend` sets `endpoint_url = COALESCE(endpoint_url, :endpointUrl)` with the claim, and the rest is the existing single signed attempt with the same `webhook-id`. While the organisation has no address, resending an unsent row throws `409 NOTIFICATION_ADDRESS_NOT_SET`: no claim, no attempt and no resend audit row. Both resend-one routes list the code in `@ApiErrorResponses`, and `errors.md` documents it. "Resend all" leaves out rows with `endpoint_url IS NULL` while no address is set; they count as neither attempted nor delivered and stay listed. When an address is set, they are resent with the rest.
8. **Audit metadata learns about businesses (D8).** The webhook audit allowlists gain `businessId`, `onboardingId` becomes optional in the outbox and resend metadata, and `businessId` is added to `WebhookResendAuditMetadata`.
9. **The panel edits and shows it (D9).** The Organization page gets a "Notifications" section with the "General notification address" field: editable with `settings:write`, text only without it, and an empty field saves `null`. The Undelivered notifications page shows a "Record" column in place of "Onboarding", "No address set" in "Last attempt" for unsent rows, and the toast "Notification not resent" with "No general notification address is set." on the `409`.
10. **What stays out (D10).** No producer of `business.stakeholders_updated` (Story 10.5) or of any other general event (10.7, 6.13, 6.19). No stored-events tab (Story 4.11 criterion 12) and no per-workflow notification address (4.11 criterion 9). No MCP tools (Story 4.17 criterion 11, Stories 12.1 and 12.2). Onboarding events still resolve their endpoint from `CLIENT_WEBHOOK_BASE_URL` and the workflow's `notify` path, including writing no outbox row when the base URL is empty.

## Context

Story 4.17 criteria 5 and 6 ask that an event not sent for lack of a general notification address shows on the undelivered list, and that its resend is refused until an address is set. Both depend on Story 4.11, whose branch shipped signing only: it never built the address (criterion 10) or the listing of events not sent for lack of it (criterion 13). 0079 therefore deferred them.

The user decided on 2026-12-23 to build criteria 5 and 6 now, narrowly, on the same branch as 0079; to keep the MCP criterion deferred; and to name the event `business.stakeholders_updated` with a minimal payload. Representing an unsent event as `ERROR` with no endpoint, and resending to the address current at resend time, are defaults chosen in planning.

## Alternatives

| Option                                                        | Why not                                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Add a status such as `UNSENT`                                 | `ERROR` already means the Conductor is not delivering the row, and a second status would drift from it  |
| Keep unsent events in a separate table                        | The list, the resend claim and the audit all read the outbox; a second table would need all three twice |
| Store the address in an environment variable                  | An operator could not change it at runtime, and the panel could not show it (0065 moves such settings)  |
| Fix the destination when the event is written                 | A row written before the address was set could never be delivered; resolving at resend time lets it go  |
| Build the stored-events tab and per-workflow address as well  | Criteria 9 and 12 of Story 4.11 are not needed by 4.17 and have no design yet                           |
| Drop unsent events when no address is set                     | The event would be lost with no trace, which is what the story forbids                                  |
| Share the URL rules by copying them into the settings service | The two copies would drift; one shared function keeps the connector and the setting identical           |

## Consequences

- An integrator or admin who sets an address gets every earlier unsent event deliverable with one resend, to the new address and with the original `webhook-id`.
- Clearing the address stops new events being delivered; they are kept as unsent rows and listed, never lost.
- `onboarding_id` and `endpoint_url` are nullable on `client_webhook_outbox`. Code that read them as always present must handle `null`; `deliverHttp` refuses a row with no endpoint with `WebhookDeliveryFailedException`. The two `CHECK`s from D4 bound which rows may have them empty.
- A resend with no address set costs one query and writes nothing, so a retry loop is harmless.
- Until Story 10.5 lands, no production code calls `notifyOrganization`; only tests exercise it.
- Reversing this means removing the setting, `notifyOrganization`, `createUnsent`, the `409`, the panel changes, and migration `0024`. Its `down` deletes `business.stakeholders_updated` rows so `NOT NULL` can be restored. Audit rows already written stay.
