# 0071. Customer data delivered as a file to an operator-named bucket

- **Status:** Proposed
- **Date:** 2026-12-14
- **Tags:** customers, connectors, storage, security
- **Supersedes:** —
- **Superseded by:** —

## Decision

A second `customer_data_delivery` adapter, `object_storage_customer_data`, writes one file
holding the customer's mapped data to a bucket the operator names. It uses the object storage
the engine already uses. The workflow designer chooses JSON or CSV for each step. Everything
else follows ADR 0066: the step type, the input, the failure exception, and the delivery
record keyed on the connector type.

1. **The adapter and its settings.**
   - It is added beside `http_customer_data`, and a `send-customer-data` step binds it by id.
   - It declares two `settingsSchema` fields, read through
     `ConnectorSettingsService.resolve(this)`. Neither is secret.
     - `bucket` (required): a bucket name of 3 to 63 characters matching
       `^[a-z0-9][a-z0-9.-]+[a-z0-9]$`, without `..`, `.-` or `-.`, and not shaped like an IPv4
       address, so a name S3 would refuse is caught as not configured.
     - `prefix` (optional): segments of `[A-Za-z0-9._-]+` joined by `/`. No segment may be `.`
       or `..`, and the prefix may not start with `/`. One trailing `/` is ignored.
   - When `bucket` equals `STORAGE_S3_BUCKET`, the bucket that holds uploaded documents, a
     prefix is required and its first segment may not be `onboardings`. The client's read
     access can then be granted on the prefix alone, without exposing staged or final uploads.
   - A missing or invalid setting, or a forbidden overlap, is answered as not configured with
     the existing `503 ConnectorNotConfiguredException`. As in ADR 0066, a misconfiguration
     writes no `customer_data.delivery_failed` row.
   - The write uses the engine's storage endpoint, region, path style and credentials
     (`STORAGE_S3_*`). The operator must grant those credentials write access to the named
     bucket.
2. **The format belongs to the step.**
   - The binding's own `config` carries `format`, either `json` or `csv`. It is required.
   - `send-customer-data`'s connector slot widens its `extras` from `fieldMapping` to `all`, so
     the step accepts `connector.config` (and a fallback entry's `config`) and passes it to the
     compiled declaration unchanged. The step type stays adapter-agnostic: it neither reads
     nor validates the config, and `http_customer_data` ignores it.
   - `validateDeclaration` refuses a missing or unknown `format`, so the workflow fails to
     load (`WORKFLOW_INVALID`) instead of failing at the send.
   - Two steps of one workflow may therefore write different formats through the same
     connector.
3. **One file per onboarding and step, at a fixed key.**
   - The key is `<prefix>/<customerId>/<onboardingId>-<stepName>.<json|csv>`. With no prefix,
     the key starts at `<customerId>/`.
   - Step names are already limited to `^[A-Za-z0-9_-]+$`, so the key needs no escaping.
   - The key carries no timestamp. It is the file counterpart of ADR 0066's
     `Idempotency-Key`: a resubmit or a loop back through the step overwrites the same file.
     The latest acknowledged write is the one that counts.
4. **The file contents.**
   - **JSON** (`application/json`) holds the same envelope as the HTTP body:
     `{ onboardingId, customerId, externalId, data: { <payload key>: <value> } }`.
   - **CSV** (`text/csv; charset=utf-8`, RFC 4180, UTF-8 without a byte-order mark, CRLF line
     ends) holds one header row and one data row.
     - The columns are `onboardingId`, `customerId` and `externalId`, then the payload keys in
       `fieldMapping` order. `validateDeclaration` refuses a CSV binding whose mapping uses one
       of those three names as a key, so no header repeats a column.
     - `null` is an empty cell, and a boolean is `true` or `false`.
     - An object or array value is written as its JSON text.
     - Cells containing `,`, `"`, CR or LF are quoted, with `"` doubled.
     - A string cell starting with `=`, `+`, `-`, `@`, a tab, a CR or `'` gets a leading `'`
       so a spreadsheet shows it as text, not a formula. Numbers and booleans are never
       touched. Guarding `'` itself means every guarded cell gains exactly one `'`, so the
       consumer strips one leading `'` from any cell and gets the original value back. This is
       applied before quoting.
     - The cell encoding is the one the operator onboardings export already uses, moved to a
       shared helper; only the delivery file guards a leading `'`.
5. **A failed write fails the same way as a failed post.**
   - `ObjectStoragePort` gains
     `writeObject({ bucket, objectKey, body, contentType, timeoutMs })`.
     `S3ObjectStorageService` implements it with `PutObject`.
   - The timeout is `HTTP_CONNECTOR_TIMEOUT_MS`, as for `http_customer_data`.
   - Every failure throws `CustomerDataDeliveryFailedException` (`502`,
     `CUSTOMER_DATA_DELIVERY_FAILED`), with a reason from the existing set:
     - `timeout` when the write was aborted by the timeout;
     - `status` with the storage's HTTP status (for example `403` access denied or `404` no
       such bucket) when the storage answered;
     - `network` otherwise.
   - No new reason is added. The exception, the audit row and the log carry no bucket, key,
     prefix or storage message.
   - ADR 0066's handling applies unchanged:
     - the error handler, retry and fallback run;
     - the submit rolls back and the onboarding stays on the step;
     - a `customer_data.delivery_failed` row and a `connector.failure_propagated` row are
       written.
6. **Recording, and keeping the local record, need no change (Story 3.3).**
   - An acknowledged write returns `accepted()`. ADR 0066 §6 then writes the
     `customer_data_deliveries` row and the `customer_data.delivered` audit row, and ADR 0069
     freezes `localRecord` on that row.
   - The delivered file is the delivery, not part of the local record. The 0069 drop deletes
     only the onboarding's own document objects, so the file stays.
   - No migration is needed.

## Context

- Story 3.5 (Epic 3, High) asks for a send-step option that writes the customer's data as a
  file to object storage, because banks still exchange files (2026-11-06). Its acceptance
  criteria:
  - one file with the mapped data is written to a configured location in JSON or CSV, named
    so that the customer and the onboarding can be told apart;
  - a failed write does not let the onboarding continue, and the operator can see why;
  - the keep-or-drop choice behaves as in Story 3.3.
- The product owner limited the destination to object storage. SFTP or a shared folder becomes
  a story of its own when a client needs one (Rafał Kucharski, 2026-11-19).
- ADR 0066 built the capability so that this adapter joins it with no engine change. Behaviour
  is keyed on the connector type, and the adapters share one input and one failure exception.
- The engine already writes uploaded documents to an S3-compatible store (Garage locally),
  under `onboardings/<onboardingId>/…` in `STORAGE_S3_BUCKET`. `ObjectStoragePort` has no plain
  write today, only upload tickets, inspect, read, promote and delete.
- A connector binding already carries an opaque, adapter-owned `config`, validated by the
  adapter's `validateDeclaration` when the workflow loads.
- The bucket, the split of settings, and the CSV formula rule were chosen by Wojciech Wójcik on
  2026-12-14.

## Alternatives

| Option                                                                           | Why not                                                                                                                                                                             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Always the engine's own bucket, under a prefix                                   | Delivered files would share a bucket with uploaded documents, so access grants and lifecycle rules for the client would sit next to data the client must never read                 |
| A separate endpoint and credentials for the file destination, as secret settings | The story asks for the storage the Conductor already uses, and connector settings are stored as plain JSON today (Story 4.4), so storage keys would sit unencrypted in the database |
| Format, or format and prefix, in the connector settings only                     | One format per deployment for this connector; the workflow designer, who knows what the client's process reads, could not choose it per step                                        |
| Prefix (location) in the workflow                                                | The operator could no longer redirect where personal data goes without publishing a new workflow version; ADR 0066 keeps the destination with the operator for the same reason      |
| A timestamp or random suffix in the file name                                    | A resubmit or loop would leave several files for one delivery, and the consumer could not tell which one is current                                                                 |
| A new failure reason such as `storage`                                           | A contract change to the audit metadata for no extra information; the storage's HTTP status already says what went wrong under `status`                                             |
| CSV values written verbatim                                                      | Banks open these files in spreadsheets; a value such as `=HYPERLINK(…)` collected from a customer would run as a formula on an operator's machine                                   |

## Consequences

- **Delivered personal data sits in plain form in a bucket the engine does not manage.**
  - The engine encrypts its database columns (ADR 0068) but not this file. The client must be
    able to read it, so it is not encrypted under the engine's key. Encryption at rest is the
    bucket's own server-side setting, which the operator configures.
  - Nothing deletes the file. Retention, and erasure through Stories 4.5 and 4.12, do not
    cover it. This is an open product question, not a rule decided here. Until it is
    answered, the operator owns the bucket's lifecycle rules.
- Granting the client read access to the bucket or prefix is the operator's job, outside the
  engine.
- A file written before the submit rolls back has no delivery row. The client may then read
  data that the engine has not recorded as delivered, the same as an HTTP `2xx` followed by a
  failed commit. The next successful submit overwrites the file at the same key.
- The engine's storage credentials must be able to write to every bucket an operator names. A
  deployment that scopes them to `STORAGE_S3_BUCKET` sees a `status` failure until that is widened.
- A CSV consumer must strip one leading `'` from every cell that starts with one. The
  documentation site's guide says so.
- The exception's description, the audit-log contract and the guide stop saying "endpoint"
  for every delivery failure, and the OpenAPI document is regenerated for the reworded
  description.
