# 0074. Consumer routes require the organisation API key

- **Status:** Accepted
- **Date:** 2026-12-15
- **Tags:** security, api, onboardings, organizations, openapi
- **Supersedes:** —
- **Superseded by:** —

## Decision

The five consumer routes of the onboarding flow require the organisation's API key in the `x-api-key` header, and an onboarding is reachable only with the key of the organisation that owns it. This amends the consequence of [0053](0053-better-auth-for-admin-authentication.md) that the public onboarding API keeps its current posture, and it is the enforcement [0073](0073-organisation-api-keys-from-the-better-auth-plugin.md) left to Story 4.2. Provider callbacks (`/v1/webhooks/*`), `/v1/health/live`, `/v1/openapi.json` and `/v1/auth/*` stay open.

The routes are `POST /v1/onboardings`, `GET /v1/onboardings/:id/state`, `POST /v1/onboardings/:id/submit`, `POST /v1/onboardings/:id/documents` and `POST /v1/onboardings/:id/documents/:documentId/complete`. Each carries `@ConsumerRoute()`, which applies `ConsumerApiKeyGuard` per route, as `@AdminRoute` does, because `OnboardingsController` mixes audiences. The key is for the consumer's backend or BFF, never a browser: CORS still allows only `Content-Type`, so a browser cannot send it.

1. **Auth off lets consumer calls through (D1).** With `ADMIN_AUTH_ENABLED` not `true`, or no verifier, the guard passes without a key and `start` uses the default organisation, as before. Production refuses `ADMIN_AUTH_ENABLED=false` (0047), so production always enforces keys. There is no second switch and no transition period: an upgraded engine refuses keyless consumer calls at once.
2. **Customer and business reads by key are deferred (D2).** 0061 and 0067 pointed at Story 4.2 for key access to those reads. This record does not deliver it: the reads stay admin routes. It stays open for a later story.
3. **Unmerged branches are listed, not edited (D3).** Each owner adds the header to their clients; the list is in the pull request description.
4. **The header is `x-api-key` (D4)**, the plugin's default and the one 0073 names.
5. **One refusal for every bad key (D5).** A missing, blank, repeated, unknown, revoked (deleted), disabled or expired key answers `401 API_KEY_REQUIRED`, so a caller cannot probe which keys exist. Verification goes through the plugin's `verifyApiKey` with `configId: 'organization'`; the engine adds no key logic. A verifier that throws unexpectedly answers `503 AUTH_UNAVAILABLE`.
6. **Another organisation's onboarding answers as an unknown id (D6).** `start` creates the onboarding in the key's organisation. For `:id` routes, an organisation that differs from the onboarding's takes the existing not-found branch: `404 ONBOARDING_NOT_FOUND` on state and submit, `404 DOCUMENT_UPLOAD_NOT_FOUND` on the document routes, never `403` (0058, 0062, 0067). Submit's rejected-attempt audit row is the one an unknown id writes. The check reuses each service's existing load, so there is no extra query. `completeDocumentUpload` now loads the onboarding before it inspects the stored object, so an inspection error cannot reveal the upload to a foreign caller.
7. **A key-store outage answers `401`, not `503` (D7).** `verifyApiKey` folds every non-API failure into an invalid result, so the engine cannot tell an outage from a bad key without bypassing the plugin.

## Context

Story 4.1 (0073) lets an admin issue organisation keys, but nothing checked them: the whole onboarding flow was open to anyone who could reach the engine, and an onboarding was created in the oldest organisation whoever called. Story 4.2 makes the key the consumer's credential and ties each onboarding to its organisation. Customers never call the engine themselves, so the key belongs to the consumer's backend.

## Alternatives

| Option                                                         | Why not                                                                                                                                   |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A global guard                                                 | One controller mixes consumer, admin and operator routes, and webhooks and health must stay open; 0053 already chose per-route decorators |
| A switch that delays enforcement                               | The story asks for keys at once; a switch is a second way to run unauthenticated in production                                            |
| `403` for another organisation's onboarding                    | It confirms the id exists elsewhere; 0058, 0062 and 0067 answer `404`                                                                     |
| Distinct codes for missing, unknown, revoked and disabled keys | They let a caller probe which keys exist                                                                                                  |
| Hand-rolled key verification, or reading the key table         | Security-critical code the plugin provides; 0073 rules it out                                                                             |
| Key access to customer and business reads now                  | Not in Story 4.2's criteria; it needs its own scoping and audit decisions                                                                 |

## Consequences

An installation upgraded from a version without keys refuses every consumer call at once, so the operator issues the first key (Admin → API keys) and configures every consumer backend with it before upgrading. The CHANGELOG says so. A scripted or manual caller of the flow sends `x-api-key` (the manual scripts read `ENGINE_API_KEY`) or runs against an engine with `ADMIN_AUTH_ENABLED=false` outside production.

Consumer calls are anonymous in the audit log: this story adds no actor type for a key, so a refused or accepted call does not name it. A key leaked from a consumer backend can start and drive onboardings of its organisation until an admin revokes it, but reaches nothing under `/v1/admin/*`. Workflow and agreement keys are global, so any organisation's key can still start any workflow.

Every verification writes `lastRequest` and `requestCount` on the key's row (0073); that is acceptable at today's volume. A key-store outage reads as `401` (point 7), so a consumer sees a credential error during one; telling the two apart means leaving the plugin's `verifyApiKey`.

The api-key plugin logs every refused key (unknown, disabled or expired) at error level through better-auth's default logger ("Failed to validate API key:"), without the key value, so unauthenticated callers can produce error-level log lines; expect noise for alerting on that level. Follow-up: route better-auth's logger through Nest's `Logger` below error level.

An onboarding started with a key of a non-default organisation belongs to that organisation, but the admin reads still resolve the default organisation (0055, one organisation in the MVP), so the admin panel does not show those rows until Story 1.3.

Reversing this means removing `@ConsumerRoute()` from the five handlers; the organisation argument on the services then arrives as `null` and every call is unscoped again.
