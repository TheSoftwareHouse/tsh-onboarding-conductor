# 0057. A workflow creates its customer through a root declaration the engine honours

- **Status:** Accepted
- **Date:** 2026-11-30
- **Tags:** customers, workflows, ddl-schema, persistence, api, organizations
- **Supersedes:** —
- **Superseded by:** [0058](0058-customer-modes-for-existing-customers.md), its rule that a `customerId` at start is always refused only

## Decision

A customer is a row in `customers`, owned by an organization. A workflow creates one by
declaring `customer: { mode: "creates", step: "<step name>" }` at its root. When that step is
accepted and takes one of its declared transitions, `OnboardingsService` creates the customer in the same transaction as the
submit and links it to the onboarding. A manual review that approves that step does the same.

1. **The engine learns a root declaration, never a step type.**
   - The `create-customer` step type marks itself through its `publish` hook: `StepPublication`
     gains a `createsCustomer` flag.
   - The compiler turns that publication into the root `customer` declaration naming the step's
     entry step, the same way it already rewrites an `agreements[].step` reference. It refuses a
     document where two steps publish the flag, or where the publication and a hand-written root
     `customer` disagree.
   - The step itself compiles to an ordinary step with no data and one `success` transition.
   - The engine reads the declaration through a `Workflow` accessor, as it does
     `getDeclaredAgreementKeys()`.
   - `packages/shared/ddl-schema/CLAUDE.md`'s rule that a step type never needs an engine change
     still holds: a root `customer` declaration written by hand on any step works the same way.
2. **The write is engine-owned and transactional, not a connector.** Connector adapters get no
   `EntityManager`, and the only DB-writing adapter (OTP) writes outside the submit transaction.
   A customer created there would survive a rolled-back submit, and linking it would update the
   onboarding row the submit already holds locked.
3. **Schema.**
   - `customers`: `id` uuid, `organization_id TEXT NOT NULL` with an `ON DELETE RESTRICT` foreign
     key to `auth."organization"`, nullable `external_id`, `created_at`.
   - A partial unique index on `(organization_id, external_id) WHERE external_id IS NOT NULL`.
   - `onboardings` gains nullable `customer_id` (`ON DELETE RESTRICT` to `customers`) and nullable
     `customer_external_id`. Both are nullable because a workflow without a customer declaration
     has none.
   - Relations are declared on the entities (ADR 0027).
4. **The customer's organization is the onboarding's** (`onboardings.organization_id`), never a
   second lookup.
5. **Start contract.**
   - `POST /v1/onboardings` accepts optional `customerExternalId` and `customerId`.
   - In this version the only mode is `creates`, so a `customerId` is always refused.
   - A `customerExternalId` is refused for a workflow that declares no customer.
   - A `customerExternalId` is refused at start (409) when a customer of the organization already has it,
     or when an unfinished onboarding of the organization (status not `approved`, `rejected` or
     `invalid`) with no customer yet holds it. The unique index is the last line of defence at
     creation.
   - The check and the creation take the same transaction-scoped advisory lock, keyed by
     organization and external id, so two concurrent starts with one id cannot both pass the check.
     A partial index on `onboardings (organization_id, customer_external_id) WHERE customer_id IS
NULL` serves the check.
   - A `null` `customerExternalId` or `customerId` is an absent key.
   - Story 2.2 adds the modes `requires-existing` and `either`, and with them a `customerId` that
     is accepted.
6. **Creation runs once.** If the onboarding already has a `customer_id` when the declared step is
   accepted again (a loop back), no second customer is created. A submit that accepts the declared
   step and a manual review that approves it share one creation path; a manual rejection or
   `invalid` verdict creates nothing.
7. **Visibility.**
   - Connector request templates gain `{{execution.customerId}}` and
     `{{execution.customerExternalId}}` beside `onboardingId` and `stepName`, so a later notify
     or http-call step can send them (Story 2.5).
   - The admin onboarding summary gains `customerId`, and `GET /v1/onboardings` gains a
     `customerId` filter, so a customer's onboardings and their outcomes can be read.
   - In a request `url`, `execution` values are percent-encoded, so an id carrying `/`, `?` or `#`
     cannot change the path or the query.
   - The `onboarding.state_changed` payload does not change; its fields are fixed and any change
     to them is breaking.

## Context

Story 2.1 asks for a dedicated step that creates the customer in the organization, links it to
the onboarding, stores the external ID passed at start, keeps the customer when the onboarding
ends rejected or invalid, and refuses a start with an existing customer ID for a workflow that
creates one. The engine has no step kinds: every authored step compiles to one step shape, and
side effects reach the engine only through connectors or root declarations
(`docs/IMPLEMENTATION.md` §2.1, ADR 0009). Agreements are the precedent for a root declaration
that names a step and is honoured by `OnboardingsService` inside its transaction.

## Alternatives

| Option                                                     | Why not                                                                                                                                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A `customer` connector type with a built-in adapter        | Writes outside the submit transaction, so orphan customers on rollback. Linking would block on the locked onboarding row. Fallback and failure policies make no sense for an internal write. |
| Teach the engine a `create-customer` step kind             | Breaks the compiled form's single step shape and ddl-schema's rule that step types need no engine change                                                                                     |
| Create the customer at onboarding start                    | The story requires the designer to choose the point in the flow                                                                                                                              |
| Accept and link `customerId` in this story                 | That is Story 2.2. One rule ("refused unless the mode accepts an existing customer") keeps 2.1's contract forward-compatible.                                                                |
| External ID uniqueness later, in Story 2.3                 | The index is free on an empty table; added later it needs a deduplicating migration                                                                                                          |
| Add `customerId` to the `onboarding.state_changed` payload | Its fields are fixed and a change is breaking for consumers; a new event type needs an outbox CHECK migration                                                                                |

## Consequences

Like `decision` and `risk-score`, the `create-customer` step costs the consumer one empty
`POST /submit`: nothing in the engine advances on its own.

A direct `INSERT` into `onboardings` keeps working, because both new columns are nullable.
`customers` rows can never be deleted while an onboarding references them (`RESTRICT`), which
fits the MVP rule that no data is deleted (ADR 0055).

A start that passes `customerId` or an unexpected `customerExternalId` now gets a 4xx where it used to
have the key silently stripped. That is a contract change for callers that sent extra keys.

Reversing this means dropping `customers` and the two `onboardings` columns. Every link between
onboardings and persons is lost.
