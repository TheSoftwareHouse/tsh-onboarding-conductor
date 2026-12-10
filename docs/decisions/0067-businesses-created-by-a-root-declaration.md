# 0067. A workflow creates its business through a root declaration, apart from any customer

- **Status:** Proposed
- **Date:** 2026-12-10
- **Tags:** businesses, workflows, ddl-schema, persistence, api, organizations
- **Supersedes:** —
- **Superseded by:** —

## Decision

A business is a row in `businesses`, owned by an organization. It is an entity of its own, not
a kind of customer. A workflow creates one by declaring `business: { mode: "creates", step:
"<step name>" }` at its root. When that step is accepted and takes one of its declared
transitions, `OnboardingsService` creates the business in the same transaction as the submit and
links it to the onboarding. A manual review that approves that step does the same. This is ADR
0057's mechanism, applied to a second entity.

1. **The engine learns a root declaration, never a step type.**
   - The `create-business` step type marks itself through its `publish` hook: `StepPublication`
     gains a `createsBusiness` flag. The step has no config, collects nothing and compiles to
     an ordinary step with one `success` transition.
   - The compiler turns the publication into the root `business` declaration naming the step's
     entry step. It refuses a document where two steps publish the flag, or where the publication
     and a hand-written root `business` disagree.
   - The engine reads the declaration through `Workflow.findBusinessDeclaration()`.
   - `creates` is the only mode in this version.
2. **A workflow declares a business or a customer, never both.**
   - A document that ends up with a root `business` and a root `customer`, in any mode and
     however each was written, is refused with `INVALID_VALUE`.
   - The refusal is located at the `create-business` step (`steps[i]`) when one exists, and at
     `business` otherwise.
   - No new `WorkflowInvalidError` reason is added; the nine reasons stay the public contract.
   - The panel's Workflow settings locks its Customer choice while a `create-business` step
     exists.
3. **Schema.**
   - `businesses`: `id` uuid, `organization_id TEXT NOT NULL` with an `ON DELETE RESTRICT`
     foreign key to `auth."organization"`, nullable `external_id VARCHAR(255)`, `created_at`.
   - A partial unique index on `(organization_id, external_id) WHERE external_id IS NOT NULL`.
   - `onboardings` gains nullable `business_id` (`ON DELETE RESTRICT` to `businesses`) and
     nullable `business_external_id`. It also gains an index on `business_id`, and a partial index
     on `(organization_id, business_external_id) WHERE business_id IS NULL` that serves the
     claim check.
   - The business's organization is the onboarding's (`onboardings.organization_id`).
4. **Start contract.**
   - `POST /v1/onboardings` accepts an optional `businessExternalId` (1–255 characters), and
     refuses it with `400 BUSINESS_EXTERNAL_ID_NOT_ACCEPTED` for a workflow that declares no
     business.
   - It answers `409 BUSINESS_EXTERNAL_ID_TAKEN` when a business of the organization already
     holds the value. It answers the same when an unfinished onboarding of the organization
     (status not `approved`, `rejected` or `invalid`) that has no business yet holds it. The
     unique index is the last line of defence at creation.
   - The check and the creation take a transaction-scoped advisory lock keyed
     `business-external-id:<organization>:<external id>`. This namespace is separate from the
     customer lock.
   - Any `businessId` is refused with `400 BUSINESS_ID_NOT_ACCEPTED`. Story 10.10 adds the modes
     that accept one.
   - A `null` value is an absent key.
5. **Creation runs once.** If the onboarding already has a `business_id` when the declared step
   is accepted again (a loop back), no second business is created. A submit and a manual approval
   share one creation path. A manual rejection or an `invalid` verdict creates nothing. A
   business created mid-flow stays when the onboarding later ends `rejected` or `invalid`.
6. **Reads are admin routes only, behind a new `business: ['read']` statement held by `admin`
   and `manager`.**
   - `GET /v1/admin/businesses`: paginated, newest first. With an `externalId` filter it returns
     the business holding that value, or nothing.
   - `GET /v1/admin/businesses/:id`: the business with its external ID.
   - `GET /v1/admin/businesses/:id/onboardings`: every onboarding of the business with its
     workflow, version and status, newest first. This is where an onboarding's outcome is
     visible on the business.
   - An unknown id and another organization's id both answer `404 BUSINESS_NOT_FOUND`.
   - Access with the organization's API key waits for Story 4.2, as it does for customers (ADR
     0061). Until then an integrator reads businesses only through an operator's session.
7. **Out of this decision.**
   - The `{{execution.*}}` connector template keys for a business.
   - A business field or filter on the admin onboarding summary.
   - Changing a business's external ID after creation.
   - Audit rows for business reads.
   - The people behind a business.
   - Any change to the `onboarding.state_changed` payload.

## Context

Story 10.1 asks for a dedicated step that creates a business in the organization and links it
to the onboarding. The business must store the external ID passed at start and refuse a reused
one. It must be findable by that ID, keep existing when the onboarding ends rejected or invalid,
and never be served to another organization. The product owner set the business apart from the
customer on 2026-11-24: the people behind a company become customers linked to it (Stories 10.4
and 10.5), so a business cannot be one of them. ADR 0057 already solved the same problem for
customers. That solution keeps the write in the submit transaction, and it keeps ddl-schema's
rule that a step type never needs an engine change. API keys (Stories 4.1 and 4.2) are not on
`develop`, so no route can be guarded by one yet.

## Alternatives

| Option                                                                       | Why not                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A business as a kind of customer (a `kind` column on `customers`)            | The product owner made it a separate entity; the people behind a business are customers linked to it, and one table would make every customer query filter on the kind |
| A generic "party" declaration and table shared by customers and businesses   | Rewrites the customer code that four stories already rely on, for one second entity; the two diverge from Story 10.4 on                                                |
| A `business` connector type with a built-in adapter                          | Writes outside the submit transaction, so a rolled-back submit leaves an orphan business, as ADR 0057 found for customers                                              |
| Allow a business and a customer in one workflow                              | Not needed by any story yet, and the result would be an unlinked pair; the user chose exclusion on 2026-12-09, and allowing it later is additive                       |
| Serve the reads on a consumer route guarded by the API key now               | Story 4.1 is unmerged; building on its branch would tie this story to another developer's work                                                                         |
| Add `execution.businessId` / `businessExternalId` to connector templates now | No 10.1 criterion needs them, and the execution type change touches about fifteen connector specs; Stories 10.4 and 10.7 will need them                                |
| Accept a `businessId` at start now                                           | That is Story 10.10; refusing it keeps 10.1's contract forward-compatible, as 0057 did for `customerId`                                                                |

## Consequences

Like `create-customer`, the `create-business` step costs the consumer one empty `POST /submit`,
because nothing in the engine advances on its own.

The customer and business paths are parallel copies: two normalizers, two compiler derivations,
two repositories, two advisory-lock namespaces. A rule changed on one, such as the
claimed-external-ID check, has to be changed on the other by hand.

A company workflow cannot create the customer for the person filling it in. That person has to
be onboarded in a workflow of their own, which is what Story 10.6 plans anyway. Lifting the
exclusion later is additive: it removes one compiler refusal and the panel lock.

`businesses` rows can never be deleted while an onboarding references them (`RESTRICT`), which
fits the MVP rule that no data is deleted (ADR 0055).

Until Story 4.2, an integrator has no machine route to find a business by its external ID, and
the second half of Story 10.1's last criterion (another organization's API key is refused)
cannot be tested.

A start that sends `businessId`, or a `businessExternalId` to a workflow without a business, now
gets a 4xx where the key used to be stripped silently.

Reversing this means dropping `businesses` and the two `onboardings` columns. The link between
onboardings and companies is lost.
