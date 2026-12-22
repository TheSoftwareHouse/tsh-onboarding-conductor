# 0078. Sign every outbound notification with an organisation secret

- **Status:** Accepted
- **Date:** 2026-12-18
- **Tags:** security, api, webhooks, encryption, audit, persistence, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

Every webhook the client outbox delivers, every `http_customer_data` post and every `http_request` call whose step sets `request.sign: true` carries a [Standard Webhooks](https://www.standardwebhooks.com) signature made with a per-organisation secret that the engine creates, stores encrypted and lets only an admin reveal or rotate. Other `http_request` calls and the provider calls stay unsigned. This extends [0064](0064-agreement-publish-triggers-nothing.md)'s webhook events and [0066](0066-send-customer-data-step.md)'s customer-data post with a proof of origin.

1. **Format (D1).** Three headers, `webhook-id`, `webhook-timestamp` and `webhook-signature`, with a `whsec_` secret, signed by the `standardwebhooks` package. `X-Webhook-Event-Id` stays, so receivers that ignore signatures keep working.
2. **A stored, encrypted secret per organisation (D2).** The new table `organization_signing_secrets` holds one row per organisation (`organization_id` is unique): a surrogate uuid `id` primary key, `secret`, `previous_secret`, `previous_expires_at`, `rotated_at`. The secret is `whsec_` plus the base64 of 32 bytes from `crypto.randomBytes`. Both secret columns are encrypted envelopes with their own AAD, as [0068](0068-mandatory-encryption-under-an-operator-supplied-master-key.md) requires, and the table joins `SWEEP_SOURCES` so master-key rotation re-encrypts it. The surrogate key exists because the sweep claims and moves rows by a uuid `id`; the migration adds the plaintext partial indexes the sweep probes. The value is stored rather than hashed because the Conductor must sign with it.
3. **Created at boot, and lazily (D3).** `SigningSecretsService.provision()` runs on `OnApplicationBootstrap`, skipped in `MODE=worker-only`, and inserts a row for every organisation that has none, in one transaction under an advisory lock. `OutboundSigner` reads through `getOrCreateCurrent(organizationId)`, which uses the same lock-and-insert, so an organisation created after boot, or a worker that starts first, still gets a secret. A delivery is never sent unsigned. If the secret cannot be read, the delivery throws before anything is sent, is audited with reason `signing`, and gives its attempt back: the row returns to `PENDING` and is tried again after its `max_backoff_ms`, so a fault on our side never uses up a notification's attempts.
4. **Rotation with a window (D4).** Rotating moves `secret` to `previous_secret`, creates a new secret and sets `previous_expires_at` to now plus the engine setting `SIGNING_SECRET_ROTATION_WINDOW_HOURS` (default 24). While the window is open the `webhook-signature` header carries two signatures, the current secret's then the previous one's, separated by a space, which is the specification's zero-downtime rotation. Rotating again during a window drops the oldest secret. There is no admin-chosen length and no "revoke previous now".
5. **Two signed paths, and a third on request (D5).**
   - The outbox signs the exact string it sends. `webhook-id` is `payload.event.id`, stable across retries; every attempt re-signs with a fresh `webhook-timestamp`.
   - `HttpCustomerDataConnector` uses its idempotency key `${onboardingId}:${stepName}` plus `:` and the SHA-256 of the body as `webhook-id`, so a step that runs again with corrected data is not dropped as a replay; the `Idempotency-Key` header stays the bare key, and receives the organisation through a new `organizationId` on `ConnectorExecutionContext`.
   - The generic `http_request` connector signs only when the step's request sets `sign: true`; the default is unsigned. It is an operator-authored call to an arbitrary endpoint, so the workflow author states which calls are notifications to the organisation's own back end, such as the new-customer announcement of Story 2.5. A signing call uses `${onboardingId}:${stepName}:` plus the SHA-256 of the body as `webhook-id`: a retry keeps it, and a step a workflow runs again with other data is not dropped as a repeat by a receiver that deduplicates on the id. It sets the signature headers after the declared ones, and is refused at load on `GET`/`DELETE` or when it declares a `webhook-id`, `webhook-timestamp` or `webhook-signature` header. A signing failure fails the call before anything is sent.
6. **The outbox records its organisation (D6).** `client_webhook_outbox.organization_id` is written at enqueue from the onboarding, because outbox rows outlive their onboarding. Migration `0022` backfills it from `onboardings.organization_id` and deletes rows left without one.
7. **The unsigned path is deleted (D7).** `WebhookService.deliver`, `deliverHttp` and `resend`, which nothing calls, are removed with their specs, so no code sends a notification without signing it.
8. **Admin only, audited (D8).** A new permission resource `signingSecret: ['read', 'write']` is held by `admin` and not by `manager`. Under `v1/admin/organization/signing-secret`, `GET` returns the dates and never the value, `POST reveal` needs `read`, `POST rotate` needs `write`. The new family `signing_secret.created` (system actor, at provisioning), `signing_secret.revealed` and `signing_secret.rotated` writes resource type `organization_signing_secret` with the organisation id; metadata allows only `previousExpiresAt`, never a secret, signature or envelope. A creation's and a rotation's row are written in the transaction that stores the secret, so neither can commit without its row.

## Context

Story 4.11 asks that a receiver can tell a Conductor notification from a forgery. Until now the outbox sent an unsigned POST, and the customer-data connector sent the same. The secret has to belong to the organisation and be readable by its admin, so that the receiving back end can verify; that rules out a one-way hash. It must exist without anyone asking, so no delivery waits on setup, and it must be rotatable without breaking receivers mid-change.

The format, the signed paths and the rotation window were decided with the user on 2026-12-18; the knowledge base holds no earlier binding record on outbound signing, and gives the secret to the admin only (Story 5.4). On 2026-12-21 the user chose to let an `http_request` step opt into signing: Story 2.5 announces a new customer through an `http-call` step, which left that notification unsigned against the story's "no notification is ever delivered unsigned".

## Alternatives

| Option                                                  | Why not                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A homemade HMAC header scheme                           | Every receiver writes its own verifier; Standard Webhooks has libraries in most languages |
| One engine-wide secret from the environment             | Every organisation shares it, and an admin cannot rotate it from the panel                |
| Store only a hash of the secret                         | The Conductor must sign with the value                                                    |
| Store the secret in plaintext                           | Breaks 0068: a database read would let anyone forge notifications                         |
| Create the secret when an admin first asks              | A delivery before that moment would go unsigned                                           |
| Cut over on rotation with a single signature            | Receivers that still hold the old secret reject deliveries until they update              |
| Always sign `http_request`                              | It is an arbitrary operator-defined call; the organisation's signature would vouch for it |
| Never sign `http_request`                               | Story 2.5's new-customer announcement is an `http-call` step and would stay unsigned      |
| A `customer.created` outbox event instead of the opt-in | Changes what Story 2.5 delivers and the public webhook contract; left to a later story    |
| Keep the unreachable `WebhookService` delivery path     | It sends without signing, which a later caller could reach                                |
| Resolve the organisation through the onboarding at send | Outbox rows outlive their onboarding, so the lookup can find nothing                      |

## Consequences

- A receiver verifies every delivery with `new Webhook(secret).verify(...)` from `standardwebhooks`, and a changed body or another secret fails.
- An `http-call` step is signed only when its author sets `sign: true`. A signed call to a third party would hand that party a request the organisation's back end accepts, so the documentation limits the flag to the organisation's own endpoints.
- Each retry carries a new `webhook-timestamp`, so a receiver's 5-minute tolerance holds across a long backoff; `webhook-id` still lets it deduplicate.
- A secret that cannot be decrypted, or a signing table a worker reaches before its migration, fails every attempt before anything is sent; each such attempt's `webhook.outbound_delivery_failed` row carries reason `signing`, without the decryption error. The attempt is not counted, so the row stays `PENDING` and is retried every `max_backoff_ms` (5 minutes) until signing works, then delivered; an unfixed fault writes one audit row per retry.
- An admin can reveal the secret at any time, and each reveal and rotation leaves an audit row without a value.
- During a window a delivery grows by one signature; after `previousExpiresAt` the old secret is unused but stays stored until the next rotation.
- Migration `0022` deletes outbox rows whose onboarding no longer exists, which is acceptable because the project is greenfield.
- Reversing this means removing the signer, the table, the column, the permission and the three actions. Audit rows already written stay.
