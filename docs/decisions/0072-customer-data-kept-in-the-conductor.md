# 0072. Selected customer data kept in the Conductor's own store

- **Status:** Proposed
- **Date:** 2026-12-15
- **Tags:** customers, connectors, persistence, security, api, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

A third `customer_data_delivery` adapter, `conductor_customer_data`, keeps the fields a
`send-customer-data` step maps as the customer's record in the Conductor. They are stored in a new
encrypted column on the customer and merged per key across steps and onboardings. The operator
reads them in the customer detail. Everything else follows ADR 0066: the step type, the mapping,
the "no customer, no send" rule, the delivery record and the failure policy.

1. **The adapter.**
   - `conductor_customer_data` is registered beside `http_customer_data` and
     `object_storage_customer_data`, and a `send-customer-data` step binds it by id. It can also
     be a fallback of another delivery adapter, or have one.
   - It has no settings (`settingsSchema.fields` is empty), so it is never "not configured". It
     ignores the binding's `config`.
   - It writes nothing itself. `execute` refuses a `null` `customerId` with the existing
     `CustomerDataCustomerMissingError` and otherwise returns `accepted` with the mapped payload.
2. **The payload travels as a side channel.**
   - `ConnectorExecutionResult` gains `keptCustomerData`, next to `customerDataDeliveries` and
     `documentExpiry` (ADR 0070 point 4).
   - The executor copies it into the `CustomerDataDelivery` it builds for an acknowledged
     `customer_data_delivery` call, as `keptData`. Only this adapter sets it.
   - The value never enters `metadata`, `context`, `submittedData`, an error or audit metadata.
3. **The write happens in the submit transaction.**
   - `OnboardingsService.recordCustomerDataDeliveries` already records each acknowledged delivery
     in the transaction that applies the step. For every delivery carrying `keptData` it merges
     the keys into the customer and stamps `kept_data_updated_at`.
   - The lock order matches `recordDocumentExpiry`: first the customer's transaction-level
     advisory lock (`lockCustomerVerification`), then a `FOR UPDATE` read of the customer row.
     Two onboardings of one customer therefore neither deadlock nor lose each other's keys.
   - The write is a targeted `UPDATE` of the two columns, never a whole-entity `save()`, so
     `document_expiry` keeps its own encryption state for the sweep.
   - A rolled-back submit keeps nothing, because the merge rolls back with it.
   - No new audit action. The existing value-free `customer_data.delivered` row names the
     connector, `conductor_customer_data`.
4. **Storage (D1): `customers.kept_data`, an encrypted `jsonb`.**
   - The value is an object `{ <payload key>: <value> }`. A null column means nothing kept.
   - It uses `createEncryptedJsonTransformer('customers.kept_data')`, the rule of ADR 0068 for a
     later column that holds personal data. `customers.kept_data_updated_at` (`timestamptz`) says
     when it last changed.
   - Migration `0019_customer_kept_data` adds both columns, nullable with no default, and a
     partial index for the sweep's plaintext probe, as `0017` does. `CUSTOMERS_SWEEP_SOURCE`
     gains `kept_data` as a marker column.
5. **Update semantics (D2): merge per key, last write wins.**
   - A key the step maps overwrites the stored value. A key it does not map is left alone.
   - Every mapped source must be answered: a `send-customer-data` step accepts `fieldMapping`
     only, and a mapped field missing from the collected data fails the step before the adapter
     runs, as for every delivery adapter (ADR 0066). An explicit `null` is written.
   - Within one step, deliveries are merged in slot order. Across onboardings, the one that
     commits last wins.
   - Like an HTTP or file delivery, an acknowledged keep is recorded even when a later slot of the
     same step rejects or ends the onboarding invalid: the data was kept, so the customer keeps it.
   - The adapter keeps the value the collected data holds. For a `file` field that is the uploaded
     document's reference, not the file. The mapping does not refuse it, but `localRecord:
essentials` erases the onboarding's documents, so after the drop the kept reference points at
     nothing. Workflows map values, not files.
6. **Read side (D3).**
   - `GET /v1/admin/customers/:id/data` gains `keptData`: `null`, or `{ fields, updatedAt }` with
     `fields` as `{ key, label, value }`, like the per-onboarding fields.
   - The route's existing `customer.data_read` audit row, written before any data is returned,
     covers it. The row carries no values.
   - The panel's customer detail shows a "Kept data" section above the per-onboarding data, and
     hides it when `keptData` is `null`.
7. **Kept data is not an essential.** ADR 0070 fixes the essentials at five values. Kept data is
   what the workflow designer chose to keep, so the 0069 local-record drop leaves it alone
   because it is not part of `onboardings.context`, not because it is an essential.

## Context

Story 3.6 asks for a step option that keeps chosen collected fields as the customer's record in
the Conductor, updated rather than duplicated by later onboardings, and shown in the customer
detail. It is the third storage target of Epic 3, after the client's endpoint (ADR 0066) and a
file in object storage (ADR 0071). The discovery call named it the "mapping pool": the client
defines what to keep and what maps onto it.

The send step already carries the mapping (`fieldMapping`, `optionalFieldMapping`), its rules, a
per-step `localRecord`, the delivery record and the failure policy, all keyed on the connector
type. A new adapter of the same type inherits all of it with no step-type or schema change.

The data collected in `onboardings.context` belongs to one onboarding and is cleared by an
`essentials` drop. A record that outlives the onboarding and merges across onboardings has to
live on the customer.

The story's MCP criterion waits for Story 12.1, which lands the MCP. The choice is validated by
`@tsh/ddl-schema` and the engine's validator, which the MCP will reuse.

## Alternatives

- **A table of kept fields, one row per customer and key.** It would record which onboarding and
  step wrote each key and allow querying by key. Rejected for now: nobody asked for per-field
  provenance, and it needs a larger migration, an encrypted value per row and its own sweep
  source. The column can be moved into such a table later.
- **The adapter writes the customer itself.** Adapters run without the submit's `EntityManager`,
  so the write would escape the transaction and survive a rollback. The side channel keeps the
  write in `OnboardingsService`, as ADR 0070 does for the document expiry.
- **Replace the whole record on each send.** Simpler, but a short follow-up workflow mapping one
  field would wipe everything an earlier onboarding kept.
- **Serve kept data on `GET /v1/admin/customers/:id`.** That route is not audited as a read of
  personal data. `:id/data` already is.

## Consequences

- A customer's kept data is personal data held for good. Erasure (Stories 4.5 and 4.12) must
  clear `customers.kept_data`.
- Kept data has no provenance per key. The operator sees when the record last changed, not which
  onboarding wrote each value.
- A later workflow cannot yet read kept data in a step or a transition. That is Story 2.4.
- `CustomerDataResponseDto` gains a field, and the OpenAPI document is regenerated.
- The encryption sweep claims a customer row when either encrypted column is pending.
