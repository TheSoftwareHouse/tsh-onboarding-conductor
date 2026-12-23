# Changelog

All notable changes to this project are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

One product version covers the whole monorepo. Every pull request adds its line under
`## Unreleased`; `pnpm version:bump` dates those lines under the new version. See
[CONTRIBUTING.md](CONTRIBUTING.md#versioning).

## Unreleased

### Added

- Engine, admin API, panel and documentation — `GET /v1/notifications/undelivered` and `POST /v1/notifications/undelivered/{eventId}/resend` let an organization's back end list the notifications the Conductor gave up delivering and send one again with its API key. A resend is one synchronous signed attempt with the same `webhook-id` and a fresh timestamp: success takes the notification off the list, failure keeps it there with a new last-attempt time and answers `200` with `delivered: false`, and neither re-enters automatic retry. An unknown, delivered or foreign event ID answers `404 UNDELIVERED_NOTIFICATION_NOT_FOUND`. An `admin` (`notification:read`/`resend`) sees the same list on a new **Undelivered notifications** page, resends one notification or all of them and reads "N of M delivered". Migration `0023` adds `client_webhook_outbox.event_id` and `last_attempted_at`; each resend writes `webhook.outbound_resend_requested` naming the operator or the API key. A new guide, "Resending notifications", describes it. An organization's **general notification address**, a new setting (`generalNotificationUrl` on `GET`/`PATCH /v1/admin/organization/settings`, now a partial update where `null` clears it; edited by an `admin` in a **Notifications** section on the Organization page, read-only for a `manager`), receives events no workflow triggered, starting with the new `business.stakeholders_updated` type (nothing emits it yet). An address that is not an absolute http(s) URL without credentials or a fragment, or is plain http in production, answers `400 INVALID_NOTIFICATION_ADDRESS`. With no address set, such an event is kept as an unsent notification (`webhook.outbound_notification_unsent`): the undelivered list marks it `reason: "no_address"` (every item gains `reason`, and `record.type` may be `business`), the panel shows "No address set", and a resend answers `409 NOTIFICATION_ADDRESS_NOT_SET` until an address is set, then delivers it to that address; "Resend all" skips unsent notifications meanwhile. Each setting that changes writes its own `organization.settings_changed` row. Migration `0024` adds `organization_settings.general_notification_url` and makes `client_webhook_outbox.onboarding_id` and `endpoint_url` nullable. The MCP tools wait for their own stories ([ADR 0080](docs/decisions/0080-general-notification-address.md), [ADR 0079](docs/decisions/0079-list-and-resend-undelivered-notifications.md), Story 4.17).
- Engine, admin API, panel and documentation — Every webhook the client outbox delivers and every `http_customer_data` post carries a [Standard Webhooks](https://www.standardwebhooks.com) signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`) made with a per-organization `whsec_` secret that the engine creates itself and stores encrypted in `organization_signing_secrets` (migration `0022`, which also adds `client_webhook_outbox.organization_id`); an `admin` reveals or rotates it in the **Signing secret** section of the API keys page (`signingSecret:read`/`write`, audited as `signing_secret.created`, `signing_secret.revealed` and `signing_secret.rotated`, never with the value), and after a rotation each delivery carries two signatures for `SIGNING_SECRET_ROTATION_WINDOW_HOURS` (default 24). `X-Webhook-Event-Id` stays. An `http-call` step signs its request the same way when it sets `request.sign: true` (refused on `GET`/`DELETE` and beside a declared `webhook-*` header; a toggle in the panel's step editor), and the "Announcing a new customer" guide now does; other `http_request` calls stay unsigned. The unreachable unsigned `WebhookService` delivery path is deleted. A new guide, "Verifying notifications", shows how to verify a delivery and refuse an old one ([ADR 0078](docs/decisions/0078-signed-outbound-notifications.md)).
- Engine and audit log — `GET /v1/onboardings/:id/verification-detail` and `GET /v1/onboardings/:id/verification-detail/images/:imageId` let an organization's back end read what the identity provider holds about the person in one of its onboardings with its API key: identity fields, documents, image metadata and screening hits in the provider's own form (`applicant`, `images`, `screeningHits`, passed through unmapped, with `connectorId` naming the provider), then each image's bytes. Both are read from the provider on the call and the engine stores none of it; Sumsub supports them, and a check opened by another connector answers `404 VERIFICATION_DETAIL_NOT_FOUND` (`VERIFICATION_IMAGE_NOT_FOUND` for an image). Each read writes an `onboarding.verification_detail_read` or `onboarding.verification_image_read` row under the `api_key` actor before the provider is called, and fails without returning data when that row cannot be written. A new `onboardings.verification_reference` column keeps the provider's reference, so the read still works after the local record is dropped. Migration `0021` copies the reference of every onboarding parked at the deploy; one whose park was released before the deploy cannot be read and answers `404 VERIFICATION_DETAIL_NOT_FOUND`. The company check (AC2) waits for Story 10.2 (Story 4.10, [ADR 0077](docs/decisions/0077-read-the-providers-verification-detail-on-request.md)).
- Engine and audit log — `GET /v1/onboardings/:id/result` and `GET /v1/onboardings/:id/documents/:documentId` let an organization's back end read an onboarding with its API key: the status, the steps it went through, the submitted data, the documents and the provider's verdict with its reasons, then each document's bytes. Another organization's onboarding answers `404`; a document that cannot be served answers `404 DOCUMENT_NOT_FOUND`. Each read writes an `onboarding.result_read` or `onboarding.document_read` row with the new actor type `api_key`, naming the key by its label, the onboarding and the time, and fails without returning data when that row cannot be written. Once the engine dropped its local record, the answer holds only the essentials and says so (`localRecordDropped`). A check reused from an earlier onboarding is not yet referenced (Story 4.9, [ADR 0075](docs/decisions/0075-consumer-reads-of-an-onboarding-with-the-api-key.md)).
- Admin panel — The **Organization** page gains a **General** section with the organization's name and ID. An `admin` (`organization:update`) renames the organization there, through better-auth's `POST /v1/auth/organization/update`, and the change is audited as `auth.organization_updated`; a `manager` sees the name as text and a direct call answers `403`. The engine adds no route (Story 1.2).
- Engine, admin API and panel — A customer's essentials survive a drop of the local record: an approved KYC stores the identity document's expiry (a date or "no expiry") on the customer when the onboarding finishes (`customer.document_expiry_recorded`), `GET /v1/admin/customers/:id` reports it as `documentExpiry`, and the customer details page shows it. A transition's `when` may read it with the new `customer` leaf (`documentExpiry`, `documentValidDays`, `agreementAccepted`), and `http_request` templates gain `{{execution.documentExpiresAt}}` and `{{execution.documentTermless}}`. Migration `0017` adds the columns and a partial plaintext index on each, and the encryption sweep re-seals both (Story 3.4).
- Engine and documentation — A `send-customer-data` step takes `localRecord` (`full` or `essentials`); without it the organization's `localRecord` setting applies, read when the delivery is acknowledged. When an onboarding finishes in any terminal state after an acknowledged `essentials` send, the engine clears its collected data, sets `local_record_dropped_at`, erases its uploaded documents and writes `customer_data.local_record_dropped`; a document it cannot erase writes `customer_data.document_erase_failed`. `customer_data.delivered` gains `localRecord`, `GET /v1/admin/customers/:id/data` reports `localRecordDroppedAt`, and the customer details page says the data was sent on (Story 3.3).
- Engine, admin API, panel and documentation — A `send-customer-data` step can bind `conductor_customer_data`, which keeps the mapped fields on the customer in the Conductor instead of sending them anywhere: no connector settings, merged per key across steps and onboardings (a mapped key overwrites, an unmapped key stays), encrypted in `customers.kept_data` with `kept_data_updated_at` (migration `0019`, re-sealed by the encryption sweep), and untouched by an `essentials` drop. `GET /v1/admin/customers/:id/data` gains `keptData`, and the customer details page shows it in a "Kept data" section above the collected data. The guide "Sending customer data" describes it (Story 3.6).
- Engine and documentation — A `send-customer-data` step can bind `object_storage_customer_data`, which writes the customer's mapped data as one JSON or CSV file (`config.format`) to the bucket and prefix an operator sets in the connector settings, at `<prefix>/<customerId>/<onboardingId>-<stepName>.<json|csv>`. A failed write stops the onboarding on the step with `502 CUSTOMER_DATA_DELIVERY_FAILED`, as for `http_customer_data`; the engine never encrypts or deletes the file. The guide "Sending customer data" describes it (Story 3.5).
- Engine — A `send-customer-data` step sends a customer's mapped data to the endpoint an operator sets in the `http_customer_data` connector settings (`customer_data_delivery`). The request carries `onboardingId`, `customerId`, `externalId` and `data`, with an `Idempotency-Key` header. An acknowledged delivery is recorded in `customer_data_deliveries` with `customer_data.delivered`; a failed one stops the onboarding on the step with `502 CUSTOMER_DATA_DELIVERY_FAILED` and `customer_data.delivery_failed`, so the client can resubmit. A workflow whose sending step can run before the customer exists fails to load. A guide, "Sending customer data", describes it.
- Admin panel — An **API keys** page under Admin (`/api-keys`), for operators with `apiKey:read`, lists the organization's API keys (label, start, creation date) and marks a disabled one. An `admin` creates a key with a label, sees its value once with a Copy button, and revokes a key after a confirmation; a `manager` sees neither the page nor the entry. Consumer routes check them from Story 4.2 (see Changed).
- Audit log — Creating, updating and revoking an organization API key write `auth.api_key_created`, `auth.api_key_updated` and `auth.api_key_revoked` rows (resource type `api_key`; metadata `name`, `start` and `organizationId`, never the key); a refused call, including a refused list or read of the keys, writes `auth.permission_missing`.
- Connectors — A KYC step of an onboarding linked to a customer sends the customer ID to the provider (Sumsub `externalUserId`, Veriff `endUserId`), so one customer is one Sumsub applicant, and a callback finds its onboarding by the park's provider reference. A submit while another onboarding of the customer waits on the connector or is in a retry answers `400 INVALID_STEP_DATA` with `KYC_CUSTOMER_VERIFICATION_IN_PROGRESS`. A reused Sumsub applicant on another level is refused with `KYC_APPLICANT_LEVEL_MISMATCH` unless the step's `connector.config` sets `existingApplicantLevel: "move"`, and a finally rejected one with `KYC_APPLICANT_FINALLY_REJECTED`. Migration `0008` adds an index on the park's connector and reference. An onboarding with no customer behaves as before.
- Admin API and panel — `POST /v1/admin/agreements` accepts an optional `expectedVersion`, the version the
  publish must produce; any other outcome answers `409 AGREEMENT_VERSION_MISMATCH` with `key`,
  `expectedVersion` and `currentVersion`. The Agreements pages publish through a dialog (`agreement:write`):
  **New agreement** and **Publish version N**
  ([ADR 0064](docs/decisions/0064-agreement-publish-triggers-nothing.md)).
- Documentation — A guide, "Collecting new consents", shows how to ask an existing customer to accept a new
  agreement version: start a consent-only workflow for them (`requires-existing` root, one step whose
  acceptance field allows only `true`). The customer's agreements list then holds both versions.
- Admin API and panel — An organization setting, `localRecord` (`full` or `essentials`), says what the Conductor keeps after a send-customer-data step; an organization that has never set it reads as `full`. `GET /v1/admin/organization/settings` (`settings:read`) and `PATCH` (`settings:write`) read and change it, and a change writes `organization.settings_changed` to the audit log. A new `settings` permission is held by `admin` (read and write) and `manager` (read), and `GET /v1/admin/session` lists it. The **Organization** page gains a **Customer data** section: an `admin` changes the value, a `manager` reads it. The setting is only stored; no step reads it yet (Story 3.3).
- Engine and admin API — A workflow can create the onboarding's business with a `create-business` step, which collects nothing and cannot sit beside a customer declaration. `POST /v1/onboardings` accepts `businessExternalId` for such a workflow (`400 BUSINESS_EXTERNAL_ID_NOT_ACCEPTED` for any other, `409 BUSINESS_EXTERNAL_ID_TAKEN` when the organization already holds it) and refuses `businessId` with `400 BUSINESS_ID_NOT_ACCEPTED`. `GET /v1/admin/businesses`, `/:id` and `/:id/onboardings` (`business:read`, held by `admin` and `manager`) read the businesses and each one's onboardings with their outcomes; another organization's business is `404 BUSINESS_NOT_FOUND`. The admin panel's Workflow settings locks the Customer choice while a `create-business` step exists.
- Admin panel — A customer opens from the **Customers** list to a details page (`/customers/:customerId`) with its external ID, creation date, every onboarding run (workflow, version, outcome; each links to the onboarding), every agreement version it accepted with its date, the document expiry ("Not known" until it is stored) and the data collected about it. Opening the collected data is written to the audit log.
- Admin API — `GET /v1/admin/customers/:id/onboardings`, `…/agreements` and `…/data` (`customer:read`) return a customer's onboardings, one row per accepted agreement version with its own `acceptedAt`, and the collected data per onboarding. Each `…/data` call writes one `customer.data_read` audit row before answering, naming the operator, the customer and the onboarding ids and no field value, and fails without returning data when that row cannot be written. Another organization's customer is `404 CUSTOMER_NOT_FOUND`.
- Admin panel — A **Customers** page under Monitor, for operators with `customer:read`, lists the organization's customers 20 to a page, newest first: customer ID, external ID, creation date and the status of the latest onboarding. One search box finds a customer by its ID or part of its external ID, and the search stays in the URL.
- Admin API — `GET /v1/admin/customers` accepts `search`, which matches the customer ID exactly (when it is a UUID) or the external ID partially, case-insensitively, and each item reports `latestOnboarding` (`{ id, status, createdAt }`, or `null` for a customer without an onboarding).
- Documentation — A guide, "Announcing a new customer", shows how an `http-call` step placed after
  `create-customer` sends the consumer's endpoint the customer ID, the onboarding ID and the
  external ID (`null` when none was set). An e2e spec checks the sent body against the stored
  customer.
- Admin API — `GET /v1/admin/customers` (filter `externalId`, paginated as `{ items, meta }`), `GET /v1/admin/customers/:id` and `PATCH /v1/admin/customers/:id` read a customer and set, change or clear its external ID. A change rewrites the copy on the customer's unfinished onboardings, writes `customer.external_id_changed` to the audit log, and answers `409 CUSTOMER_EXTERNAL_ID_TAKEN` when a customer, or an unfinished onboarding without a customer, already holds the value, the rule starting an onboarding applies. Another organization's customer is `404 CUSTOMER_NOT_FOUND`.
- Admin API — A `customer` permission (`read`, `write`) gates those routes; `admin` and `manager` hold both, and `GET /v1/admin/session` lists them.
- Admin API and panel — `GET /v1/admin/agreements/:key/workflows` lists the workflows whose non-retired
  revisions, drafts included, declare an agreement key. The admin panel gains an Agreements page under
  Build (`agreement:read`): a list of families with Search and Type filters, and a details page per
  family with Versions and Workflows tabs
  ([ADR 0060](docs/decisions/0060-agreement-family-routes.md)). `/:key/workflows` also requires
  `workflow:read`, and the Workflows tab is hidden without it.
- Admin API — `@AdminRoute` accepts several permissions and grants a route only when the operator's
  role holds all of them; an `auth.permission_missing` row lists them comma-separated.
- Organization ownership — Agreements, workflows and onboardings belong to an organization
  (`organization_id`, a foreign key to better-auth's `auth."organization"` with `ON DELETE RESTRICT`).
  Migration `0004` creates a `Default organisation` when none exists, or adopts the oldest, and
  assigns every existing row to it. New rows go to the oldest organization; no query filters by
  organization yet. `auth."organization"` gains an unused nullable `"parentId"`.
- Admin API — A platform super admin is an `admin` member of every organization, kept by the engine when a user becomes or stops being a super admin and at engine start. Their membership cannot be changed or left from the organization (`403 SUPERADMIN_MEMBERSHIP`), and `GET /v1/admin/session` lists `admin` and its permissions for them. A role change whose membership sync fails is undone and answers `500 SUPERADMIN_MEMBERSHIP_SYNC_FAILED`, and an engine start also removes grants left on a user who is no longer a super admin. An organization role must be exactly one of `admin` or `manager`. The audit log gains `auth.superadmin_membership_granted`, `auth.superadmin_membership_revoked` and `auth.user_role_change_reverted`.
- Audit log — A `403` from better-auth's own endpoints, such as a manager changing a member's role, writes an `auth.permission_missing` row naming the path and the error code.
- Admin API — Removing a member from an organization also ends that user's sessions and writes `auth.user_sessions_revoked`.
- Admin API — A user who belongs to no organization, has no pending invitation and is not a super admin can no longer sign in: `403 NO_ORGANIZATION_ACCESS`, "Your account has no access to any organization." Removing a member from their last organization therefore also blocks their sign-in; inviting them again restores it. The admin panel's sign-in page shows the message.
- Admin panel — The invitation page offers "Continue with Microsoft" beside the password sign-up when Microsoft sign-in is enabled.
- Admin API — `GET /v1/admin/connectors/options` lists each connector's `id`, `name`, `type` and whether it is configured under `workflow:read`, so organization members see connector identities, never settings, when editing workflows; the editor's connector picker uses it.
- Admin API — `GET /v1/admin/session` returns the signed-in operator's identity, active organization, role and `resource:action` permissions, from the engine's own role table. Any valid session may call it.
- Admin panel — Each operator sees only the pages and actions their permissions allow: the sidebar drops sections they cannot open, a forbidden URL shows "No access to …", and write controls they cannot use (workflow edit and publish, export, review, connector and encryption changes, organization invitations and roles) are hidden. The sidebar footer shows the operator's role. A refusal for a missing permission re-reads the operator's access, so a role changed meanwhile shows without a reload. Changing a user's platform role on the Users page also refreshes the Organization page's members, since the engine syncs that role into organization membership, and saving or clearing connector settings also refreshes the workflow editor's connector picker.
- Audit log — Every invitation, membership change, organization update, platform user change (a single revoked session included), invitee sign-up, password change or reset, two-factor switch and backup-code regeneration made through the sign-in endpoints writes one `auth.*` row naming the operator who made it.
- Graph workflow editor — The admin panel's draft editor has an Authored graph tab: add steps from a
  palette, wire ports, edit each step's config in a generated form, drag steps (saved as
  `meta.position`) and undo or redo, saving the same document the JSON tab edits. A stored version
  opens the same canvas read-only. Fields get a validation editor per type and can be renamed, with
  references following; an HTTP call's request is a form; unclear settings carry a hint; every
  problem a step has is listed in full, on the canvas and in its inspector. The compiled graph's
  inspector names the authored step a compiled step came from. A step's scoring rules are edited in
  its inspector, and its node lists the scores they touch; a condition picks its score from the ones the workflow declares, and a field name in a condition or setting is suggested from the fields the workflow stores. A setting that fails its step type's
  schema shows a short reason under it, and the step's problem names the setting instead of a bare
  error code. A consent — a `consents` section's acknowledgement, or a yes/no field of a custom
  step — is tracked as an agreement from its step, and Workflow settings lists every agreement with
  its step and field picked from those consents. The details header keeps the version picker and a
  draft's actions on the right, stacked, with the title wrapping on the left. The compiled graph routes
  and labels its edges the way the Authored graph does, and dashes only loops back. A connector
  fallback offers only connectors of the primary's type, and changing the primary's type clears the
  connector ids it no longer fits. A custom step's transitions are edited under Ports — added,
  removed, reordered, with their status, condition and reason — instead of deep in its settings. Each inspector section's title stays pinned while the section scrolls. The inspector's labels, add and remove buttons, list entries and empty values follow one
  style across every section. Card titles, field labels and secondary text read as three distinct levels. List entries are white cards and named groups of settings, such as
  Validation, sit on a tinted panel, so a form's structure shows at a glance.
- Forking under a new ID — The admin panel renames the copy's connector `sourceKey`s from the new
  workflow ID, so the fork no longer fails its first publish with `WORKFLOW_SOURCE_KEY_CONFLICT`.
- Unsaved-changes guard — Leaving a workflow draft with unsaved edits, for another page or another
  version, now asks first; a reload or closing the tab gets the browser's own prompt.
- Customers — The `create-customer` step creates the onboarding's customer when a submit at it is
  accepted. The step takes no config and collects nothing, so it costs the applicant one empty
  `POST /submit`; a manual review that approves the step creates the customer too.
  `POST /v1/onboardings` accepts `customerExternalId` for a workflow that has the step; a taken
  `customerExternalId` (held by a customer or by an unfinished onboarding that has none yet)
  answers `409 CUSTOMER_EXTERNAL_ID_TAKEN`, and two concurrent starts with one id cannot both pass.
  The customer remains if the onboarding later ends `rejected` or `invalid`. The admin onboarding
  summary carries `customerId`, `GET /v1/onboardings?customerId=` lists a customer's onboardings
  with their outcomes, and an `http_request` connector reads `{{execution.customerId}}` and
  `{{execution.customerExternalId}}`, `null` until the customer exists; in `request.url` these
  `execution` values are percent-encoded. Migration `0006` adds `customers` and two nullable
  `onboardings` columns. See
  [ADR 0057](docs/decisions/0057-customers-created-by-a-root-declaration.md).
- Customers — A workflow can start for an existing customer. A `create-customer` step with
  `acceptExisting: true` makes it accept either a new or an existing customer, and a root
  `"customer": { "mode": "requires-existing" }` makes it require one. `POST /v1/onboardings` then
  accepts a `customerId`, links that customer of the organization at start and copies its
  `externalId` into `customerExternalId`. A missing id for a `requires-existing` workflow answers `400 CUSTOMER_ID_REQUIRED`
  and an unknown one `404 CUSTOMER_NOT_FOUND`. The admin panel's Workflow settings has a Customer
  select. See [ADR 0058](docs/decisions/0058-customer-modes-for-existing-customers.md).

### Changed

- **Breaking:** Admin sign-in — With `ADMIN_AUTH_ENABLED=true` the engine refuses to start while no active superadmin exists and `AUTH_SUPERADMIN_EMAIL` / `AUTH_SUPERADMIN_PASSWORD` are unset or name an existing account that is not an active superadmin. The superadmin seeded from them must change that password at its first sign-in: until then the panel shows only a change-password screen, `GET /v1/admin/session` reports `passwordChangeRequired: true`, other admin routes answer `403 ADMIN_PASSWORD_CHANGE_REQUIRED` and sign-in endpoints other than session, change-password and sign-out answer `403 PASSWORD_CHANGE_REQUIRED`; `/change-password` to the same password answers `403 PASSWORD_UNCHANGED`. Migration `0020` adds `auth."user"."mustChangePassword"`; superadmins seeded earlier are not affected (Story 5.1, ADR 0076).
- **Breaking:** Onboarding API — `POST /v1/onboardings`, `GET /v1/onboardings/:id/state`, `POST /v1/onboardings/:id/submit`, `POST /v1/onboardings/:id/documents` and `POST /v1/onboardings/:id/documents/:documentId/complete` require the organization's API key in the `x-api-key` header. Without a valid key (missing, unknown, revoked or disabled) they answer `401 API_KEY_REQUIRED`; an onboarding started with a key belongs to the key's organization, and another organization's onboarding answers as an unknown id (`404 ONBOARDING_NOT_FOUND` or `DOCUMENT_UPLOAD_NOT_FOUND`). The check applies at once, with no switch: **before upgrading, create the organization's first API key in Admin → API keys and configure every consumer backend with it**, because the upgraded engine refuses their calls without it. The key is for a backend or BFF, never a browser. With `ADMIN_AUTH_ENABLED=false`, allowed outside production only, the key is not checked. Provider callbacks, `/v1/health/live` and the admin routes are unchanged. The manual test scripts read `ENGINE_API_KEY`. See [ADR 0074](docs/decisions/0074-consumer-routes-require-the-organisation-api-key.md) (Story 4.2).
- **Breaking:** Encryption — The engine always encrypts `onboardings.context` and the `audit_log`
  payloads (`before`, `after`, `metadata`), and `ENCRYPTION_KEY` is required in every mode. An engine
  without it, or running the `.env.dist` development key under `NODE_ENV=production`, refuses to
  start. Developers copy the new `ENCRYPTION_KEY` line from `.env.dist` into their `.env`; without
  it the engine and `pnpm openapi:generate` fail. `PATCH /v1/admin/encryption` is removed, as are
  `enabled` and `keyConfigured` from `GET /v1/admin/encryption`, and the admin panel loses its
  on/off switch. The engine creates its first data key and encrypts stored rows on its own. To
  rotate the master key, restart every process with the new key in `ENCRYPTION_KEY` and the old one
  in `ENCRYPTION_KEY_PREVIOUS` (Story 4.3).
- Decisions — [ADR 0062](docs/decisions/0062-customer-detail-reads.md) (customer detail reads) is Accepted; the customer detail it describes shipped in #131.
- **Breaking:** Admin API and Onboarding API — Agreements are accepted only in workflow steps, and publishing a version touches no onboarding
  ([ADR 0064](docs/decisions/0064-agreement-publish-triggers-nothing.md)). To ask a customer to accept a new
  version, start a consent-only workflow for them (guide "Collecting new consents").
  - `POST /v1/admin/agreements` no longer links the new version to onboardings that accepted an older one and
    writes no `agreement.linked` row for them; `linkedOnboardings` is gone from the response and from the
    `agreement.version_published` audit metadata.
  - `POST /v1/onboardings/:id/agreements` (the operator's link), `POST /v1/onboardings/:id/agreements/:agreementId/accept`
    (the public accept), the `onboarding.agreement_pending` webhook event and the `AGREEMENT_NOT_FOUND` error are
    removed. The admin panel used none of them.
  - Submitting the step that declares an agreement accepts the version the onboarding was linked to at start,
    not the family's newest. An onboarding that sees a version published mid-flow accepts the one it started
    with and reads `outdated`.
  - `GET /v1/onboardings?agreementStatus=outdated` stays per onboarding, so an older onboarding keeps reading
    `outdated` after the customer accepts in a new one; `GET /v1/admin/customers/:id/agreements` shows what the
    customer accepted.
- **Breaking:** Admin API — `GET /v1/admin/agreements` now lists agreement families (`key`, `type`,
  `currentVersion`, `versionCount`, `usedByCount`, `lastPublishedAt`; filters `search` and `type`) instead of
  every published version. Read versions from `GET /v1/admin/agreements/:key/versions`, which answers
  `404 AGREEMENT_FAMILY_NOT_FOUND` for a key nobody has published; the `key` filter is gone.
- Contributor tooling — The shared Claude Code settings enable the `tsh-product-management` plugin.
  The Husky pre-commit hook drops the two lines Husky 9 deprecates.
- **Breaking:** Admin API — Publishing a workflow draft that declares an agreement `key` with no
  published version now answers `409 AGREEMENT_NOT_PUBLISHED` with the `key` and stores nothing;
  publish the agreement, then send the same request again. Do not retry it automatically. The admin panel's toast names the key, and the engine logs
  a warning at boot for each such key of a published workflow and still starts.
- **Breaking:** Agreements — `agreements.workflow_id` and `fk_agreements_workflow` are dropped
  (migration `0007`; [ADR 0059](docs/decisions/0059-agreements-unlinked-from-workflows.md)):
  agreements are organisation-wide and workflows reference them by `key` alone. Stop every replica
  of the previous version before upgrading: once migration `0007` runs, their agreement reads fail
  on the missing column. The migration refuses to run if any row holds a `workflow_id`.
- **Breaking:** Customers — `POST /v1/onboardings` now refuses a body with a `customerId` unless
  the workflow accepts an existing customer (`400 CUSTOMER_ID_NOT_ACCEPTED`; see Added) and a
  `customerExternalId` sent to a workflow without a `create-customer` step
  (`400 CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED`). Both keys were stripped before. Remove them from start
  requests that send them.
- **Breaking:** Organizations — No one can create an organization, a superadmin included
  (`POST /v1/auth/organization/create` answers `403`), and no one can delete one
  (`POST /v1/auth/organization/delete` answers `404`). The admin panel's create-organization form is
  gone. Every engine start makes each superadmin an `admin` of the default organization, so they can
  invite operators; `AUTH_SUPERADMIN_EMAIL` and `AUTH_SUPERADMIN_PASSWORD` seed the first one. See [ADR 0055](docs/decisions/0055-one-organization-in-the-mvp.md).
- **Breaking:** Organization ownership — A direct `INSERT` into `agreements`, `workflows` or
  `onboardings` now needs `organization_id`. Stop every replica of the previous version before
  upgrading: once migration `0004` runs, its inserts fail on the `NOT NULL` constraint.
- **Breaking:** Admin API — The organization role `owner` is removed and `admin` takes its place. Migration `0005` rewrites every stored `owner` (members and pending invitations) to `admin`; a request that sends `role: "owner"` now gets `400 Role not found: owner`. The organization role `member` is renamed `manager`, so room is left for narrower roles later: migration `0005` rewrites every stored `member` to `manager`, and a request that sends `role: "member"` now gets `400 Role not found: member`. `GET /v1/admin/session` returns `organizationRole: "manager"`. The admin panel labels the roles Admin, Manager, Super admin and User.
- Admin panel — The Onboardings Workflow and Workflow version filters are pickers fed by the engine's workflow lists instead of text fields; the version is cleared when the workflow changes.
- Admin panel — Filter selects (Onboardings, Workflows, Logs) use the panel's own `Select` instead of the browser's native select.
- **Breaking:** Admin authentication — Operators now sign in through better-auth, built into the
  engine, instead of Microsoft Entra ID bearer tokens. Admin routes (`/v1/admin/*`, the operator
  reads, export and agreement link on `/v1/onboardings`, the pending-connector reconcile and the
  manual review decision) need a better-auth session cookie, not an `Authorization: Bearer` header,
  and a caller that sends only a token gets `401 ADMIN_SESSION_REQUIRED`. Each route also needs a
  permission (`onboarding:read`, `workflow:publish`, `connector:write` and so on) held by the
  operator's role in their active organization, or the platform `superadmin` role; a role without
  it gets `403 ADMIN_PERMISSION_MISSING`. `admin` holds every permission; a `manager` holds
  `onboarding:{read,review,export}`, `workflow:{read,write,publish}` and `agreement:{read,write}`, and
  no connector, encryption or audit permission. Two-factor authentication (TOTP) is optional: each
  operator turns it on or off on the panel's new Account page, and an operator who has it is asked
  for a code at sign-in. Accounts are by invitation only, and the first
  superadmin is seeded from `AUTH_SUPERADMIN_EMAIL` and `AUTH_SUPERADMIN_PASSWORD`. A BFF or script
  that used an Entra client-credentials token needs an operator account instead; there is no API
  key. Removed: `ADMIN_SSO_PROVIDER`, `AZURE_TENANT_ID`, `AZURE_API_AUDIENCE`,
  `ADMIN_REQUIRED_ROLES`, `VITE_SSO_PROVIDER`, `VITE_AZURE_CLIENT_ID`, `VITE_AZURE_TENANT_ID`,
  `VITE_AZURE_API_SCOPE` and `VITE_AZURE_REDIRECT_URI`. Added, required while
  `ADMIN_AUTH_ENABLED=true`: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_SMTP_URL` and
  `AUTH_MAIL_FROM`; optional: `AUTH_SUPERADMIN_EMAIL`, `AUTH_SUPERADMIN_PASSWORD` and the Microsoft
  triple `AUTH_MICROSOFT_CLIENT_ID`, `AUTH_MICROSOFT_CLIENT_SECRET`, `AUTH_MICROSOFT_TENANT_ID`.
  Microsoft sign-in is now optional and skips the engine's TOTP step, so require MFA in the tenant.
  Migration `0003` creates the `auth` schema; the audit actions `auth.token_rejected` and
  `auth.role_missing` are replaced by `auth.session_missing` and `auth.permission_missing`, and the audit identity is now `userId`, `email`, `platformRole` and
  `organizationId`. The manual review route, which was open until 2026-11-01, is part of this
  surface. CORS now allows credentials and `POST`, and no longer allows `Authorization`.
- Admin panel — Every page shows loading, error and empty states through one set of components:
  a spinner that appears after 150 ms, "Unable to load …" with Retry, "No access to …", not-found
  pages with a link back, and empty and no-match messages under the table's column headers.
- Compiled workflow graph — The tab formerly named Graph is Compiled graph (`?view=graph` still
  opens it) and draws a dashed frame around the compiled steps one authored step produced.
- Workflow validation — A failure in one step's connector field mappings, conditions, scoring or
  transitions now carries that step's `path` (`steps[i]`) instead of none, so the admin panel and
  `pnpm workflow:compile` name the step to fix.
- Fonts — The commercial TWK Everett files are no longer in the repository and the typeface is no
  longer referenced. The documentation site and the admin panel ship Inter Tight and JetBrains Mono
  (SIL Open Font License) as their only type.
- Tooling — `.claude/settings.local.json` is no longer tracked and is git-ignored, so each person's
  local Claude Code settings stay on their machine. `tsh-product-design`, the one plugin it enabled,
  moved to the shared `.claude/settings.json`.

### Fixed

- Admin API — `GET /v1/admin/customers/:id/data` reads the workflow definitions on its own transaction's connection instead of taking a second one from the pool, so enough simultaneous reads can no longer hang the engine.
- Workflow validation — A field two steps both store (for example a consent collected in two `consents` steps) is reported at the authored step that stores it the second time (`path: "steps[i]"`) instead of with no location. The admin panel shows each validation reason in words — "A field another step already stores at step …" — and points an `agreements[i].acceptedWhen` failure at the step that agreement names, while any other agreement failure keeps its raw path; `pnpm workflow:validate` prints the location after the reason. A `consents` step or section added from the panel starts with a consent key no other consent in the workflow uses and whose field no step already stores (`terms`, then `terms2`, …), so adding a second one no longer fails as a duplicate field (Story 7.1).
- **Security:** Admin authentication — An email sign-up must send the id of the invitation mailed
  to its address (`invitationId`); knowing an invitee's address is no longer enough to register it
  first and accept the invitation as them. The panel's invitation page sends it, and the account
  starts with a verified email.
- **Security:** Engine — An admin write (anything but `GET`, `HEAD` or `OPTIONS`) whose `Origin` is
  neither `ADMIN_PANEL_ORIGIN` nor the engine's own is refused with `403 ADMIN_ORIGIN_REFUSED` and
  audited as `auth.origin_refused`, so a page elsewhere on the same site cannot forge one with the
  `SameSite=Lax` session cookie. A request without `Origin` is not a browser's and is judged by its
  session as before.
- Admin authentication — The invitation email links to the panel the inviter used, so it works
  when the panel runs apart from the engine (`pnpm dev`), and a failed password-reset email is
  logged as `AUTH_PASSWORD_RESET_MAIL_FAILED` instead of disappearing.
- Admin panel — Cached reads no longer outlive the session that fetched them. Signing out, a
  session that expires or is revoked, or a sign-out in another tab clears the cache; another
  operator, a changed platform role or a switch of the active organization resets every query, and
  the organization switcher reloads its list. A `401` from any read or write drops the reads not on
  screen and re-reads the session, so a lost session returns to the sign-in form. Before, the next
  operator could see the previous one's data.
- Docs — The API reference no longer lists an archived 0.1 version while 0.1 is still the current version.

## 0.1.2 — 2026-10-16

### Added

- OTP providers — The engine now generates, hashes and checks one-time codes itself; SMS and
  email providers only deliver them. Two built-in `otp_verification` connectors ship:
  `twilio_sms_otp` (Twilio Programmable Messaging) and `smtp_email_otp` (through the SMTP
  connector). A workflow's `otp-verify` step picks one by id and can fail over to another through
  its `fallback` chain.
- `OTP_DATABASE_POOL_SIZE` — Size of the connection pool the one-time-code checks use, opened
  beside the main pool (default `5`).

### Changed

- **Breaking:** `TWILIO_VERIFY_TIMEOUT_MS` is renamed `OTP_SMS_TIMEOUT_MS`.
- **Breaking:** Connector mocks — `mock_phone_verification` and `mock_email_verification` are
  replaced by one `mock_otp`; update `CONNECTOR_MOCKS` to name `twilio_sms_otp` and
  `smtp_email_otp`, as `.env.dist` does.

### Removed

- **Breaking:** Twilio Verify — The `twilio_verify` connector and its fraud tooling are gone; a
  workflow that names it must switch to `twilio_sms_otp` or `smtp_email_otp`. Per-number
  throttling is not yet replaced.

## 0.1.1 — 2026-10-16

### Added

- Deployment environment name — Every deployment names itself with a required `ENVIRONMENT_NAME`, a
  lowercase slug such as `dev`, `staging`, `pre-prod` or `prod`; the admin panel shows it in its
  sidebar. The name is a label only and changes no behaviour.

### Changed

- `NODE_ENV` is required — It no longer defaults to `development` and must be `development`,
  `production` or `test`; the engine refuses to start otherwise.
- `.env` only — The engine no longer falls back to `.env.dist`; a start without a `.env` fails
  validation instead of booting on the sample's values. Copy it with `cp .env.dist .env`.
- Engine image — The Docker image no longer sets `NODE_ENV=production`; whatever runs it must pass
  `NODE_ENV` and `ENVIRONMENT_NAME`.
- Docker Compose — The engine and worker take `NODE_ENV` and `ENVIRONMENT_NAME` from `.env` and
  refuse to start when either is missing, instead of hard-coding `NODE_ENV=development`.
- Versioning — The version is bumped by hand with `pnpm version:bump`, which also regenerates the
  OpenAPI document and the API reference, instead of on every merge into `main`; every pull request
  adds its own line to this changelog.

## 0.1.0 — 2026-10-13

### Added

- First versioned release — Everything merged into `main` up to this point.
- Workflow engine — JSON workflow definitions stored in the database, with typed steps (form, file
  upload, OTP, terms and conditions, manual review, scoring), conditional validation and
  transitions, and versioned publishing.
- Public onboarding API — Start an onboarding, read its current step schema from `/state`, submit
  step data, and receive state changes through client webhooks.
- Connectors — Sync and async execution, fallback between providers, HMAC verification, and
  adapters for HTTP, SMTP/MailHog, SendGrid, Twilio Verify, Sumsub and Veriff; credentials are set
  up from the admin panel.
- Audit and security — Audit logs for engine decisions, webhooks and error responses, and
  encryption of personal data at rest.
- Admin panel — Azure SSO sign-in, onboarding list and details, audit log with filters, connector
  setup, and workflow list, details and creation.
- Documentation — A Docusaurus site with guides, an API reference generated from the engine's
  OpenAPI document and a gallery of the workflow fixtures.
- OpenAPI document — The engine's HTTP contract is generated from its route and DTO decorators,
  committed, and served at `GET /v1/openapi.json`.
- Agent skills — Claude Code skills for authoring workflows and building BFFs against the engine,
  with golden-set evals.
- Tooling — Docker Compose stack with Garage as the local object store, and the engine image
  bundling the admin panel.
