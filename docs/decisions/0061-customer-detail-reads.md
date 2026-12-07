# 0061. Customer detail reads: onboardings, accepted agreements and audited collected data

- **Status:** Proposed
- **Date:** 2026-12-07
- **Tags:** customers, api, audit, admin-panel, security
- **Supersedes:** —
- **Superseded by:** —

## Decision

The customer detail page reads through three admin routes under `/v1/admin/customers/:id`. Each
route is guarded by `@AdminRoute({ resource: 'customer', action: 'read' })`, resolves the customer in
the organization first, and answers `404 CUSTOMER_NOT_FOUND` for an unknown or foreign id, as
`GET /:id` does.

| Route                  | Answers                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /:id/onboardings` | `{ items }`: every onboarding of the customer with workflow key, version, status and dates, newest first, unpaginated |
| `GET /:id/agreements`  | `{ items }`: one row per accepted agreement version, with that acceptance's own `acceptedAt`, newest first            |
| `GET /:id/data`        | The collected data per onboarding, newest first. Audited                                                              |

1. **Routes under customers, one permission.**
   - The routes sit under `customers` rather than `/v1/onboardings`, because they are scoped to the
     organization and need only `customer:read`, which `admin` and `manager` hold.
   - No new permission is added.
2. **Agreements per acceptance.**
   - The query reads `onboarding_agreements` with status `accepted` over the customer's onboardings,
     joined to `agreement_versions` and `agreements`.
   - Each row carries its own `accepted_at` and the version it accepted.
   - It does not join through `agreements.workflow_id`.
3. **Audited, fail-closed data read.**
   - `GET /:id/data` writes one `customer.data_read` audit row in the same transaction, before the
     response is built.
   - The actor is the operator, the resource is `customer` and its id, and the metadata is
     `{ onboardingIds }`. No field value enters the audit log.
   - If the audit write throws, the request fails and returns no data.
   - The row is written when the customer has no onboardings, because a read happened.
   - `GET /:id`, the list and the other two routes write no such row.
4. **One field projection, shared with the CSV export.**
   - The persisted-field rule (`step.data` entries with `persist !== false`, in step order) and
     `humanizeKey` move to `onboardings/domain/collected-data-fields.ts`.
   - The export keeps using them, and its output does not change.
   - The data response lists declared fields in step order and puts context keys the definition does
     not declare, or all of them when the definition is not found, in `otherData`.
5. **Module boundary.** `CustomersModule` imports `WorkflowsModule` for the definitions and never
   imports `OnboardingsModule`, which imports it. It reaches the onboarding and agreement tables
   through the transaction's `manager`.
6. **Scope of Story 8.2.** The per-record read audit is delivered for the panel and admin API path
   only. The MCP path and the CSV export are not covered.
7. **Deferred.**
   - Story 3.3's "dropped local record" is not modelled, and no flag is invented. Today the record is
     always kept.
   - The document expiry is stored nowhere until Story 3.4, so the page shows "Not known".

## Context

Story 2.7 asks for a customer page with the onboarding runs, the accepted agreements, the document
expiry and the collected data, and for the read of that data to be audited (Story 8.2).

No route returns an onboarding's collected data: `onboardings.context` is encrypted when encryption
is on, and only the CSV export reads it. `GET /v1/onboardings?customerId=` exists, but its query has
no organization filter and it requires `onboarding:read`. The agreements summary `findSummaries`
pairs `MAX(accepted_at)` with the latest accepted version, so its date can belong to another version.

The developer chose a new admin endpoint for the data, with an audit row on every read, and
`customer:read` rather than a new permission, on 2026-12-04.

## Alternatives

| Option                                                  | Why not                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Reuse `GET /v1/onboardings?customerId=` in the panel    | No organization filter, needs `onboarding:read`, and returns no collected data |
| Reuse `findSummaries` for the agreements                | Its date can belong to another version than the one it reports                 |
| An audit row per field                                  | Floods the log, and adds nothing the onboarding ids do not already say         |
| Put the field values in the audit metadata              | Copies personal data into a log with a longer life than the record             |
| Audit after the response is built, and ignore a failure | A failed audit write would leave a read nobody can trace                       |
| A separate permission for collected data                | Declined by the developer: `customer:read` is the one gate for customer data   |
| A second copy of the field rule in the customers module | The page and the export would drift apart on which fields they show            |

## Consequences

- An operator sees a customer's whole history in one place, and every opening of the collected data
  is traceable to the operator, the customer and the onboardings read.
- A failure of the audit table stops the data read. That is intended: no read goes untraced.
- Each opening of the page writes one audit row, however often the operator reloads it.
- A manager can read collected data, because `customer:read` is enough.
- `GET /v1/onboardings` keeps its missing organization filter. That is harmless with one
  organization (0055) and worth closing before a second exists.
- `AUDIT_ACTION_ENTRY_TYPES` gains `customer.data_read`.
- Reversing this means removing the routes and the action. Audit rows already written stay.
