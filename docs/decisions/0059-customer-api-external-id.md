# 0059. The admin customer API reads customers, looks them up by external ID and changes it

- **Status:** Proposed
- **Date:** 2026-12-03
- **Tags:** customers, api, auth, audit, persistence
- **Supersedes:** —
- **Superseded by:** —

## Decision

The engine exposes customers through three admin routes. Each route is guarded by
`@AdminRoute` and scoped to the organization.

| Route                                              | Permission       | Answers                                                                                      |
| -------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| `GET /v1/admin/customers?externalId=&page=&limit=` | `customer:read`  | One page of the organization's customers, newest first. With `externalId`, the match or none |
| `GET /v1/admin/customers/:id`                      | `customer:read`  | The customer, or `404 CUSTOMER_NOT_FOUND`                                                    |
| `PATCH /v1/admin/customers/:id` `{ externalId }`   | `customer:write` | The updated customer; `404`, `409 CUSTOMER_EXTERNAL_ID_TAKEN`, `400 VALIDATION_ERROR`        |

1. **Permission.** `ADMIN_PERMISSION_STATEMENTS` gains `customer: ['read', 'write']`, and both the
   `admin` and `manager` roles hold it. Integrators get API-key access with Story 4.2. Until then,
   these routes have no anonymous twin.
2. **Organization scope.**
   - Every route reads only the organization's rows.
   - An unknown id and another organization's id both answer `404 CUSTOMER_NOT_FOUND`, as in 0058.
3. **What `externalId` accepts.**
   - The key is required, and its value is either a string of 1–255 characters or `null`.
   - `null` clears the ID, and `""` is a `400`.
   - A value equal to the current one changes nothing and writes no audit row.
4. **One rule for a claimed ID, shared with start.**
   - A value is claimed when a customer of the organization holds it, or when an unfinished
     onboarding of the organization with no customer yet holds it (0057 §5).
   - `PATCH` takes the same advisory lock as start before the check.
   - Start and `PATCH` call one repository method for the check.
   - The unique index `uq_customers_organization_external_id` is the last line of defence, and a
     violation of it also answers `409`.
5. **Copies on onboardings.**
   - In the same transaction, the new value is written to `onboardings.customer_external_id` on the
     customer's onboardings whose status is not terminal.
   - Finished onboardings keep the value they ran with.
6. **Audit.** Each change writes one `customer.external_id_changed` row in the same transaction:
   - the actor is the operator;
   - the resource is `customer` and its id;
   - the metadata holds the previous and the new value and the number of onboardings updated.

## Context

Story 2.3 asks for four things: attaching an integrator's identifier to a customer, returning it
with the customer, looking customers up by it, and refusing an ID another customer of the
organization already holds.

0057 and 0058 stored the external ID at creation and enforced uniqueness. Both deferred a customer
API to this story. The only integrator route today is `POST /v1/onboardings`, and it is
unauthenticated. API keys for integrators are Stories 4.1 and 4.2, still to do.

`{{execution.customerExternalId}}` reads the onboarding's copy. If that copy were left stale, an
open onboarding would notify the integrator's systems with an ID they no longer use.

The developer chose the admin guard and the rewrite of open copies on 2026-12-03.

## Alternatives

| Option                                                                | Why not                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Public routes, unauthenticated like start                             | Anyone who reaches the engine could enumerate customers by external ID and relabel them                 |
| Wait for API keys (Story 4.2) before any customer route               | Leaves the story's criteria and the panel's coming customer screens (2.6, 2.7) with nothing to build on |
| A lookup-only route (`GET /v1/admin/customers/by-external-id/:value`) | Story 2.6 needs a paginated list anyway; one list route with an `externalId` filter serves both         |
| Rewrite the copy on every onboarding of the customer                  | Rewrites history: a finished onboarding would claim it ran with an ID it never saw                      |
| Leave every copy as it was                                            | Open onboardings would keep sending the old ID through `{{execution.customerExternalId}}`               |
| `""` as "clear"                                                       | Two spellings for one intent; 0057 already treats `null` as the absent value                            |

## Consequences

- An operator, and through Story 4.2 an integrator, can relabel a customer without restarting
  anything.
- An ID still held by an unfinished onboarding that has not yet created its customer cannot be
  taken. The operator must wait for that onboarding to finish or create its customer.
- The panel's permission mirror gains `customer:read` and `customer:write`.
- Reversing this means removing the routes and the statement. Rewritten copies and audit rows stay
  as they are.
