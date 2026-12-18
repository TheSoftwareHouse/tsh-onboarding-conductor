---
id: configuration
title: Configuration
sidebar_label: Configuration
description: How the engine is configured, what a fresh copy of the sample gives you, and which switches matter before a deployment.
---

→ Everything is configured through environment variables in `.env`. Start from `.env.dist`: it lists every variable with a comment explaining what it is for and what it must contain, and it is the place to look before searching the code.

## Two rules

- **A missing `.env` fails at start.** The engine reads `.env` only; `.env.dist` is the sample, never a fallback.
- **Configuration is validated at boot.** A wrong or missing value stops the start with a message naming it, rather than surfacing later on someone's onboarding.

## What a fresh copy gives you

A copy of `.env.dist` runs locally with no accounts anywhere. Emails go to MailHog instead of a real inbox, the example workflows use stand-in connectors, and the admin panel's sign-in is switched off so you can open it without an identity provider.

Provider credentials are not environment variables at all. SendGrid, SMTP, Sumsub, Veriff, and Twilio and SMSAPI (the `twilio_sms_otp` and `smsapi_sms_otp` connectors, for one-time codes by SMS) are configured as **connector settings**: operators set them through the admin panel's Connectors tab or `PUT /v1/admin/connectors/{connectorId}`, and the database is the only place they live. `twilio_sms_otp` needs three fields there: `accountSid`, `authToken` and `messagingServiceSid`. `smsapi_sms_otp` needs one, `apiToken` (an OAuth token from the SMSAPI customer panel), and takes two optional ones: `senderName`, a sender name verified on the SMSAPI account (without it SMSAPI uses the account's default), and `apiHost`, which defaults to `api.smsapi.pl` and is set to `api.smsapi.com` for an account at smsapi.com. A workflow chooses between the two SMS providers by the connector id on its `otp-verify` step. One-time codes by email (`smtp_email_otp`) need no settings of their own, because they send through the SMTP connector. Only deployment settings such as timeouts stay in `.env`.

## The variables, by area

Published ports follow one rule throughout: a `*_PORT` variable changes only what Docker Compose publishes to your machine. Inside the Compose network the engine reaches `postgres:5432`, `redis:6379`, `garage:3900` and `mailhog:1025` regardless, so the `*_URL` values need changing only for direct, non-Compose access from your host.

| Area                       | Variables                                                                                                                                                                                                                                     | Notes                                                                                                                                                                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment                | `ENVIRONMENT_NAME`, `NODE_ENV`                                                                                                                                                                                                                | Which environment this deployment is, and whether it runs as `development`, `production` or `test`. Both are required. See [Environments](#environments).                                                                                                                         |
| Engine                     | `MODE`, `PORT`, `ENGINE_PORT`, `ADMIN_PANEL_ORIGIN`                                                                                                                                                                                           | `MODE` matters only for direct starts; Compose pins the engine to `api-only` and the worker to `worker-only`. `ADMIN_PANEL_ORIGIN` is the one origin the CORS check lets through, for the Vite dev server.                                                                        |
| Workflows and templates    | `WORKFLOWS_USERS_DIR`, `EMAIL_TEMPLATES_USERS_DIR`                                                                                                                                                                                            | Where your own workflows and email templates live. `built-in/` and `fixtures/` ship with the engine; fixtures are skipped when `NODE_ENV=production`.                                                                                                                             |
| Data                       | `DATABASE_URL`, `POSTGRES_PORT`, `REDIS_URL`, `REDIS_PORT`, `OTP_DATABASE_POOL_SIZE`                                                                                                                                                          | Postgres holds everything; Redis carries the client-webhook queue. One-time-code checks use a small Postgres pool of their own, `OTP_DATABASE_POOL_SIZE` connections (default 5) on top of the engine's.                                                                          |
| Documents                  | `STORAGE_DRIVER`, `STORAGE_S3_*`                                                                                                                                                                                                              | S3-compatible object storage for uploaded documents. Garage stands in locally and in CI; it publishes an S3 API on `STORAGE_S3_PORT` and no web console.                                                                                                                          |
| Providers                  | `OTP_SMS_TIMEOUT_MS`, `SUMSUB_BASE_URL`, `SUMSUB_TIMEOUT_MS`, `VERIFF_BASE_URL`, `VERIFF_TIMEOUT_MS`, `HTTP_CONNECTOR_TIMEOUT_MS`, `HTTP_CONNECTOR_SECRETS`                                                                                   | Deployment settings only; credentials are connector settings. `HTTP_CONNECTOR_SECRETS` is the JSON map a workflow's generic HTTP connector references as `{{secrets.<alias>.<key>}}`.                                                                                             |
| Stand-ins                  | `CONNECTOR_MOCKS`                                                                                                                                                                                                                             | Which mock stands in for which connector. Applied only when `NODE_ENV=test`; every other environment reads and ignores it.                                                                                                                                                        |
| Provider callbacks         | `CONNECTOR_CALLBACK_UNSIGNED_TYPES`                                                                                                                                                                                                           | Connectors whose provider does not sign callbacks. In production their callbacks are accepted only if listed here; a listed connector accepts unauthenticated requests on a guessable URL, so put a network allowlist in front. The signing secret itself is a connector setting. |
| Client webhooks            | `CLIENT_WEBHOOK_BASE_URL`, `CLIENT_WEBHOOK_TIMEOUT_MS`, `WEBHOOK_OUTBOX_*`                                                                                                                                                                    | Where the engine posts events about onboardings. Leave the URL empty to disable. HTTPS is required in production.                                                                                                                                                                 |
| Admin sign-in, engine side | `ADMIN_AUTH_ENABLED`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_SMTP_URL`, `AUTH_MAIL_FROM`, `AUTH_SUPERADMIN_EMAIL`, `AUTH_SUPERADMIN_PASSWORD`, `AUTH_MICROSOFT_CLIENT_ID`, `AUTH_MICROSOFT_CLIENT_SECRET`, `AUTH_MICROSOFT_TENANT_ID` | See below.                                                                                                                                                                                                                                                                        |
| Admin sign-in, panel side  | `VITE_AUTH_ENABLED`, `VITE_ENGINE_API_BASE_URL`                                                                                                                                                                                               | Public values only. The engine adds `VITE_AUTH_MICROSOFT_ENABLED` to what it serves the panel, derived from the Microsoft settings, so the panel learns whether to show the button and never sees a secret.                                                                       |
| Local inbox                | `MAILHOG_HTTP_PORT`                                                                                                                                                                                                                           | The MailHog UI. SMTP is never published to the host.                                                                                                                                                                                                                              |
| Data encryption            | `ENCRYPTION_KEY`, `ENCRYPTION_KEY_PREVIOUS`, `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS`, `ENCRYPTION_SWEEP_POLL_INTERVAL_MS`, `ENCRYPTION_SWEEP_BATCH_SIZE`, `ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS`                                       | Always on. `ENCRYPTION_KEY` is required; `ENCRYPTION_KEY_PREVIOUS` is for rotating it. See [Encrypting data at rest](#encrypting-data-at-rest).                                                                                                                                   |

## Environments

Every deployment declares the environment it is with two variables, and refuses to start without either:

- `ENVIRONMENT_NAME` is the label operators see in the admin panel's sidebar. Use any lowercase slug — `dev`, `staging`, `pre-prod`, `prod`, `prod-eu`. It never changes behaviour.
- `NODE_ENV` is `development`, `production` or `test`, and is what the engine acts on. `test` is for automated test runs; deployments use the other two.

| Behaviour                                                    | `development`               | `production`                                                  |
| ------------------------------------------------------------ | --------------------------- | ------------------------------------------------------------- |
| Fixture workflows and fixture connectors                     | Loaded                      | Skipped                                                       |
| `CLIENT_WEBHOOK_BASE_URL`                                    | HTTPS, or HTTP to localhost | HTTPS only                                                    |
| Callbacks from a connector whose provider does not sign them | Accepted                    | Accepted only if `CONNECTOR_CALLBACK_UNSIGNED_TYPES` names it |
| `ADMIN_AUTH_ENABLED=false`                                   | Allowed                     | Refused at start                                              |
| Environment name in the admin panel                          | Grey                        | Red                                                           |

`CONNECTOR_MOCKS` applies under neither: only a `NODE_ENV=test` run puts a mock in a real connector's place.

A typical promotion path runs the environments you test against as `development` and the ones that hold real applicants' data as `production`:

```bash
# dev
ENVIRONMENT_NAME=dev
NODE_ENV=development

# staging
ENVIRONMENT_NAME=staging
NODE_ENV=development

# pre-prod
ENVIRONMENT_NAME=pre-prod
NODE_ENV=production

# prod
ENVIRONMENT_NAME=prod
NODE_ENV=production
```

Each environment is its own deployment, with its own database, so connector credentials, workflow connector selections and onboardings never cross between them. Give pre-prod the providers' sandbox credentials and prod the live ones through each environment's own Connectors tab.

## Before you deploy

Operator sign-in uses better-auth, built into the engine, and is **on unless explicitly turned off**, so a deployment that forgets to configure it refuses to serve admin data rather than serving it to anyone. Operators sign in with email and password, plus an authenticator code once they have turned two-factor authentication on, or with Microsoft; accounts are by invitation only.

- `ADMIN_AUTH_ENABLED` is what protects onboarding data: with it on, every operator route requires a session whose operator holds the route's permission. It defaults to on. It also decides whether the seven onboarding-flow routes require an organisation API key in `x-api-key`; with it off no key is checked: starting an onboarding uses the default organisation, and the other six routes are unscoped. Setting it to `false` is refused outright when `NODE_ENV=production`.
- With it on, the engine refuses to start without `BETTER_AUTH_SECRET` (at least 32 characters; generate one with `openssl rand -base64 32`), `BETTER_AUTH_URL` (the engine's own absolute http or https URL, the base for cookies and links), `AUTH_SMTP_URL` and `AUTH_MAIL_FROM`. The last two carry invitation and password-reset mail; `smtp://mailhog:1025` reaches the local MailHog. Keep the secret out of source control.
- `AUTH_SUPERADMIN_EMAIL` and `AUTH_SUPERADMIN_PASSWORD`, set together or not at all, create the first superadmin on startup, only while no superadmin exists. With sign-in on, the engine refuses to start while no active superadmin exists and the pair is unset, because invitations are the only other way in. The account must replace this password at its first sign-in before the panel opens. Every start makes each superadmin an `admin` member of the default organization, so they can invite operators, whether or not the pair is set. Two-factor authentication is optional for it, as for every operator: each turns it on or off on the panel's Account page. Once the account exists, the pair can come out of the environment.
- `VITE_AUTH_ENABLED` only decides whether the panel renders its sign-in gate. It ships as `false` in the sample so a fresh clone runs without an account. Never deploy with it false.
- `AUTH_MICROSOFT_CLIENT_ID`, `AUTH_MICROSOFT_CLIENT_SECRET` and `AUTH_MICROSOFT_TENANT_ID`, all three or none, add "Sign in with Microsoft". Register `<BETTER_AUTH_URL>/v1/auth/callback/microsoft` as the app's redirect URI. The tenant must be a concrete tenant GUID, never `common`, `organizations` or `consumers`.

:::warning Microsoft sign-in skips the authenticator code
A user who signs in through Microsoft is not asked for an authenticator code by the engine. The engine relies on the Microsoft tenant's own multi-factor policy, so enabling Microsoft sign-in is a deployment requirement: enforce MFA for the app in that tenant with Conditional Access, or those accounts have no second factor at all. Invitations are matched on the email Microsoft reports, which is only safe inside the one tenant you configured.
:::

Browsers reach the sign-in endpoints at `/v1/auth` on the engine's own origin. A panel served from a different origin than the engine (the Vite dev server) works because the engine allows `ADMIN_PANEL_ORIGIN` with credentials; `Secure` cookies apply when `NODE_ENV=production`, so serve production over HTTPS. See [Authentication](../api/authentication) for how permissions work.

## Encrypting data at rest

The engine always encrypts what a user submits during an onboarding (`onboardings.context`) and the audit log's payloads (`audit_log.before`, `audit_log.after` and `audit_log.metadata`), and an engine without `ENCRYPTION_KEY` refuses to start. Nothing switches it off. What you decide is the key, and you supply it in `.env`.

Encryption protects the database, not what leaves it. The admin panel's **Export CSV** button, `GET /v1/onboardings/export`, writes the collected data decrypted into the file; each export leaves an `onboardings.exported` audit row naming the operator and the filters, never the data.

### The required key

Generate a key with:

```bash
openssl rand -base64 32
```

Put the result in `ENCRYPTION_KEY` on every engine process — `engine` and `engine-worker` alike — and restart. It must be exactly that: a base64-encoded 32-byte value, or the engine refuses to start and names the problem. This holds in every `MODE` and every `NODE_ENV`.

`ENCRYPTION_KEY` does not encrypt your data directly. It is the master key: the engine uses it to wrap the data keys that actually protect the data, and stores those wrapped keys in the database rather than in the clear. On first start the engine creates the first data key itself, and a background sweep encrypts everything already stored, a batch at a time. Every row stays readable while it runs, and a row the sweep has not reached yet is still plain JSON. The Encryption page shows how many rows are pending, and the count reaches zero.

`.env.dist` ships a development key so a fresh clone starts. It is public. The engine refuses it when `NODE_ENV=production`, so a production `.env` copied from the sample fails at start instead of running under a key anyone can read.

:::danger Back up ENCRYPTION_KEY before you store real data
There is no recovery path. Losing `ENCRYPTION_KEY` makes every data key it wrapped, and everything those keys ever encrypted, permanently unreadable — store it wherever you already keep other production secrets, and never in `.env.dist`, a commit, or a log.
:::

### What stays readable in a dump

A database dump without the key shows no customer data in the encrypted columns, but it is not empty of identifiers. These stay readable:

- `applicantId` on `connector_applicant_references`, and the external ids (`customers.external_id`, `onboardings.customer_external_id`). The engine looks them up by equality.
- Staff identifiers: the actor on each audit row, `created_by` and `updated_by`, and the admin users' tables.
- Connector settings (`connectors.settings`), until credentials are encrypted in Story 4.4.
- Uploaded document bytes, until Story 4.7.
- Scores, pending-connector state and the webhook outbox payload, which hold numbers, ids and statuses.

### Rotating the master key

To replace `ENCRYPTION_KEY`, generate a new key, then restart **every** engine process at the same time (`engine` and `engine-worker`) with the new key in `ENCRYPTION_KEY` and the old one in `ENCRYPTION_KEY_PREVIOUS`. At start the engine re-wraps every stored data key, retired ones included, under the new key. No onboarding or audit row is rewritten. Once the engine is running, remove `ENCRYPTION_KEY_PREVIOUS` and restart again; from then on the new key alone reads everything.

Restart the processes together: one still running with the old key alone cannot open a data key another process has already re-wrapped.

If a stored data key matches neither variable, the engine does not start. The error names the key's id and the fingerprint of the master key that wrapped it. Fingerprints are not secret, and they identify the key to supply as `ENCRYPTION_KEY_PREVIOUS`, or as `ENCRYPTION_KEY` if it is still the current one.

:::warning Rotation does not reach backups
A backup taken before the rotation still opens with the old master key. Keep the old key for as long as you keep those backups.
:::

### Rotating a data key

Rotate from the Encryption page's **Add key** action, or by calling `POST /v1/admin/encryption/keys`. Rotating adds a new data key, retires the previous one, and requires no downtime and no change to `ENCRYPTION_KEY`. The new key is reported as pending for one refresh interval (see below) while every engine process learns of it, and only then protects new writes.

Nothing else moves. Rotation is lazy — a stored row keeps naming the key it was written under, and migrates to the current key only the next time it is written. A row that is never written again, a completed onboarding above all, stays on its original key indefinitely. Expect the key ids in the database to stay mixed after a rotation; that is the design, not a sweep still catching up.

A retired key is never deleted — every key that has ever protected data stays in the key history, so a database dump still yields all of them, wrapped. Rotation therefore limits exposure to data encrypted from that point forward, not exposure to what an earlier key already protected.

### Rotating on a schedule

The engine can also rotate the data key by itself. The Encryption page's **Automatic key rotation** select offers every 48 hours, every 96 hours, every week, every 2 weeks, every 30 days, or off; the first key the engine creates starts **off**, because a rotation moves no stored data and so accumulates keys without reducing what any one of them protects. The equivalent call is `PATCH /v1/admin/encryption/rotation` with `{ "interval": "1w" }`, or `{ "interval": null }` to stop.

The countdown is the active key's age, not the moment you chose the interval. Adding a key yourself therefore starts it over, and so does each automatic rotation — the new key carries the same schedule. The flip side: choosing an interval shorter than the active key has already been alive makes a rotation due immediately, and the engine performs it within one check (`ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS`, a minute by default). The page tells you which case you are in, either naming the date of the next rotation or saying it is due now.

An automatic rotation is a rotation like any other: the same grace window, the same laziness, the same audit rows — recorded as the engine's own work (`system`) rather than an operator's. It runs only on a process started with `MODE=worker-only` or `MODE=all`, as the sweep does.

### Re-encrypting everything onto the current key

Rotation deliberately leaves stored data alone, so if a data key's material is ever exposed, the
rows written under it keep naming it. The Encryption page's **Re-encrypt all** action — or
`POST /v1/admin/encryption/reencryption` — is what moves them: it records a standing request, and
the background sweep works through every onboarding and audit row a batch at a time until all of
them name the current key. Each row is decrypted and re-encrypted inside one transaction, so
nothing is ever stored unencrypted.

The page shows the same pending count as any other sweep, and the request clears itself when
nothing is left to move.

### Tuning

Four settings tune the background work and how quickly a change reaches every running engine process:

- `ENCRYPTION_SWEEP_POLL_INTERVAL_MS` and `ENCRYPTION_SWEEP_BATCH_SIZE` — how often the sweep runs and how many rows it moves per pass. The sweep runs only on a process started with `MODE=worker-only` or `MODE=all`; a pure `MODE=api-only` process never runs it.
- `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS` — how often each engine process refreshes its view of the current keys, and therefore how long every change waits before it takes effect. Leave the default unless you are running multiple engine processes and need a change to reach all of them faster.
- `ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS` — how often the engine checks whether the automatic-rotation schedule has come due. The schedule itself is not configured here; this only sets how promptly a due rotation is noticed.

If a row cannot be moved — its ciphertext no longer verifies, or it was encrypted under a data key this engine's `ENCRYPTION_KEY` cannot unwrap — the sweep skips it, records one `encryption.reencryption_failed` audit row naming the table and the row, and moves on; the pending count on the Encryption page then stays above zero until the cause is fixed.
