# 0058. A workflow declares whether it creates, requires or accepts an existing customer

- **Status:** Accepted
- **Date:** 2026-12-01
- **Tags:** customers, workflows, ddl-schema, api, admin-panel
- **Supersedes:** [0057](0057-customers-created-by-a-root-declaration.md), its rule that a `customerId` at start is always refused only
- **Superseded by:** —

## Decision

A workflow's root `customer` declaration has three modes.

| Mode                | Declared by                                               | `step`    | Start without `customerId`          | Start with `customerId`                         |
| ------------------- | --------------------------------------------------------- | --------- | ----------------------------------- | ----------------------------------------------- |
| `creates`           | a `create-customer` step                                  | required  | runs; the step creates the customer | `400 CUSTOMER_ID_NOT_ACCEPTED`                  |
| `either`            | a `create-customer` step with `acceptExisting: true`      | required  | runs; the step creates the customer | linked from the start; the step creates nothing |
| `requires-existing` | the root alone, `customer: { mode: "requires-existing" }` | forbidden | `400 CUSTOMER_ID_REQUIRED`          | linked from the start                           |

A workflow with no declaration refuses a `customerId` (`400 CUSTOMER_ID_NOT_ACCEPTED`), as before.

1. **Authoring.**
   - The `create-customer` step gains an optional `acceptExisting` boolean. Its publication tells
     the compiler to emit `either` instead of `creates`.
   - `requires-existing` is written at the root. The panel's Workflow settings offers it as a
     choice, which is disabled while the document has a `create-customer` step.
   - The compiler refuses `requires-existing` together with a `create-customer` step. It also
     refuses a hand-written root whose mode or step disagrees with the step's publication.
   - The normalizer refuses a `step` on `requires-existing` and a missing `step` on the other two
     modes.
2. **Linking at start.**
   - A `customerId` is looked up in the onboarding's organization. An unknown id and an id of
     another organization both answer `404 CUSTOMER_NOT_FOUND`, so a caller cannot tell whether a
     customer exists elsewhere.
   - The found customer is written to `onboardings.customer_id`. Its `external_id` is copied to
     `onboardings.customer_external_id`, so `{{execution.customerExternalId}}` holds the customer's
     own value.
3. **`customerExternalId` belongs to creation only.** It is accepted only when the onboarding will create
   the customer (`creates`, or `either` without a `customerId`). With a `customerId`, or under
   `requires-existing`, it answers `400 CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED`. Changing an existing
   customer's external ID is Story 2.3.
4. **Creation is unchanged.** 0057's rule holds: the declared step creates a customer only when the
   onboarding has none, so `either` started with a `customerId` passes through the step.

## Context

Story 2.2 lets an integrator start an onboarding for an existing customer, refuses a start without
one when the workflow requires it, refuses an unknown customer or one of another organisation, and
lets an "either" workflow create the customer when none is given. Its technical note says every
workflow declares one of the three modes (2026-11-05, refined 2026-11-07).

0057 shipped only `creates` and refused every `customerId` as an interim contract. That interim
rule was designed so this story could relax it.

## Alternatives

| Option                                                                      | Why not                                                                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| All three modes only at the root, hand-written                              | The graph editor's users would need the JSON tab for the most common choice, which belongs on the step              |
| `requires-existing` as a step type                                          | It creates nothing and collects nothing; a step that exists only to carry a flag adds an empty submit for no reason |
| Distinguish "unknown" from "another organisation" (`404` / `403`)           | Reveals whether a customer id exists in another organisation                                                        |
| Accept a `customerExternalId` beside a `customerId` and update the customer | That is Story 2.3's API; doing it at start would change a customer as a side effect of starting an onboarding       |
| Ignore a stray `customerExternalId` silently                                | Hides a caller's mistake; 0057 already refuses unexpected keys with a 400                                           |

## Consequences

A start for an existing customer is linked before any step runs. Connectors see
`execution.customerId` from the first step on, and the admin summary shows the customer at once.

A `requires-existing` workflow can never be started without a customer, so a demo or test script
must create one first, through a `creates` workflow, until Story 2.3 adds a customer API.

Reversing this means returning to `creates` only. Onboardings already linked to existing customers
keep their links.
