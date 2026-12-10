# 0063. A KYC provider knows a linked customer by its customer ID, and a callback finds its onboarding by the park's provider reference

- **Status:** Accepted
- **Date:** 2026-12-07
- **Tags:** customers, connectors, kyc, webhooks, persistence
- **Supersedes:** —
- **Superseded by:** —

## Decision

When an onboarding is linked to a customer, a KYC provider receives the customer's ID as the
person's identity, so every verification of that customer at that provider lands on one
applicant. A callback finds the onboarding it decides through the provider reference recorded in
the onboarding's park, not through an identifier the provider echoes back.

1. **Identity sent to the provider.** `KycSubmission` gains `customerId: string | null`, read from
   `ConnectorExecutionContext.customerId` when the step executes.
   - Sumsub: `externalUserId` is the customer ID. `createApplicant` already answers a `409` with
     the existing applicant's ID, and that ID becomes the park's `providerReference`.
   - Veriff: the session gets `endUserId` set to the customer ID. `vendorData` stays the onboarding
     ID and the session ID stays the reference, so Veriff's correlation does not change.
   - With `customerId` null, both providers receive exactly what they receive today.
2. **Correlation by the park.** `AwaitingCallbackConnectorResolver` gains a lookup by
   `(connectorId, providerReference)` over unfinished onboardings' `pending_connector`. The KYC
   kernel tries it first whenever the event carries a reference. When it finds nothing, or the
   event carries no reference, the kernel falls back to today's lookup by the onboarding ID the
   event echoes; an echoed customer ID matches no onboarding there and is acknowledged as today.
   0039's rule stands: the park is the only correlation source.
3. **Index.** A migration adds a partial expression index on
   `(pending_connector->>'connectorId', pending_connector->>'providerReference')` where
   `pending_connector IS NOT NULL`.
4. **In-flight onboardings.** Their Sumsub applicants echo the onboarding ID, and their parks hold
   the applicant ID as `providerReference`. Either lookup in point 2 finds them after deploy. A
   park with no `providerReference` (the field is optional) is reached by the fallback.
5. **One open verification per customer.** A KYC step of an onboarding linked to a customer
   refuses to submit while another unfinished onboarding of the same customer still has an open
   verification. A verification is open while that onboarding is parked on the same connector, or
   while its context holds `kycOutcome: "retry"` from any KYC connector and its current step can
   still lead to a step bound to a KYC connector, because a retry verdict clears the park while
   the person resubmits. Once the workflow has moved past every KYC step (for example a retry
   routed to manual review and approved), the retry no longer blocks (developer, 2026-12-08).
   - A reused Sumsub applicant whose review is `pending`, `queued` or `prechecked` is refused the
     same way, before any upload, so an operator rejecting the first onboarding while the provider
     still reviews it does not lead to a failed upload.
   - An applicant `onHold` is not refused: Sumsub blocks only `moveToLevel` in that state, and an
     operator decides an on-hold verdict in the admin panel without taking the applicant off hold
     at Sumsub, so refusing it would block the customer with no open verification on the engine's
     side. On the `"move"` path of point 6 it is refused as `KYC_APPLICANT_LEVEL_MISMATCH` before
     `moveToLevel` (code review, 2026-12-10).
   - The submit answers `400 INVALID_STEP_DATA` and is rolled back, like any retryable invalid
     data. The reason `KYC_CUSTOMER_VERIFICATION_IN_PROGRESS` sits on the step's first document
     field, and nothing is sent to the provider.
   - A thrown error is not used, because the connector executor retries it and falls back to the
     next provider (0007).
   - The check and the submit run under a transaction-scoped advisory lock on the customer ID, so
     two simultaneous submits cannot both pass it.
   - The product owner chose this rule for Sumsub on 2026-12-07, knowing that an abandoned waiting
     onboarding blocks its customer until an operator rejects it. On 2026-12-08 the product owner
     extended it to Veriff and asked that an onboarding in a retry also blocks.
6. **A reused Sumsub applicant on another level is the workflow's choice.** Sumsub's
   `providerConfig` gains `existingApplicantLevel: "refuse" | "move"`, default `"refuse"`.
   - `"refuse"`: the submit answers `400 INVALID_STEP_DATA` with the reason
     `KYC_APPLICANT_LEVEL_MISMATCH` on the first document field, and nothing is uploaded.
   - `"move"`: the provider calls `POST /resources/applicants/{applicantId}/moveToLevel` before the
     first upload.
   - The product owner asked on 2026-12-08 not to impose the move, as it is the consumer's decision.
     On 2026-12-09 they accepted the option as a rare case, on condition that refusing stays the
     default and moving is a setting of the workflow.
   - When it happens: a customer's applicant was created at one Sumsub level (say a basic level in
     their first onboarding), and a later onboarding of the same customer reaches a KYC step whose
     `levelName` is another one (say an enhanced level). Sumsub checks an applicant against the
     documents and questionnaire its level asks for, and the customer has only one applicant.
   - Where it is set: in the workflow, under the KYC step's `connector.config`
     (`"connector": {"id": "sumsub_kyc", "config": {"existingApplicantLevel": "move"}}`). The step's
     own config does not accept the key.
   - When to choose `"move"`: a workflow written to take an already verified customer to another
     level, for example to raise them to enhanced due diligence. The applicant then stays on the new
     level for every later onboarding of that customer. Leave the default when a level mismatch
     means the customer started the wrong onboarding, so an operator or the consumer can decide.
   - A status that carries no `levelName` skips the comparison and is logged as
     `SUMSUB_APPLICANT_LEVEL_UNKNOWN`.
7. **A finally rejected customer is not checked again.** When the reused Sumsub applicant's last
   review is `RED` with `reviewRejectType: FINAL`, nothing is uploaded and the submit answers
   `400 INVALID_STEP_DATA` with the reason `KYC_APPLICANT_FINALLY_REJECTED` on the first document
   field. The onboarding stays on the step, and the consumer or an operator decides what follows.
   - A connector `rejected` result is not used: KYC steps route only on `success` and `kycOutcome`
     (0005), and rejection reasons are a closed list in `@tsh/ddl-schema` (developer, 2026-12-08).
   - A new applicant after a final rejection is left to a later, per-organisation option (product
     owner, 2026-12-08).

## Context

Story 2.8 (knowledge base, `docs/epics/02-customers/08-one-provider-applicant-per-customer.md`)
asks that one person is one record at the provider however many onboardings they go through. The
product owner fixed on 2026-11-24 that the reusable identity is the customer and that no separate
identifier is introduced.

Today both providers receive the onboarding ID — Sumsub as `externalUserId`, Veriff as
`vendorData` — and the kernel matches a callback by that ID. Every onboarding therefore creates a
new Sumsub applicant. Story 2.2 (0058) made a customer linkable from the start of an onboarding,
and `ConnectorExecutionContext` already carries `customerId`. Stories 2.9, 6.10 and Epic 10 build
on one applicant per customer.

Sumsub's documentation, read on 2026-12-07, settles how far one applicant can be shared:

- A webhook carries no identifier of a single check. `correlationId` names the originating
  request, `inspectionId` is deprecated, and no API call lets the caller pass a value that the
  webhook echoes ([user verification webhooks](https://docs.sumsub.com/docs/user-verification-webhooks)).
- A check cannot be requested while the applicant is `pending`, `queued` or `prechecked`, so one
  applicant runs one check at a time. A reviewed applicant takes new documents and a new check
  without a reset ([request applicant check](https://docs.sumsub.com/reference/request-applicant-check)).
- `moveToLevel` is refused while the review is `pending`, `queued` or `onHold`
  ([change level](https://docs.sumsub.com/reference/change-level-and-reset-steps)).

Two onboardings of one customer waiting at Sumsub would therefore share one reference, and a
webhook could not say which one it decides. The superseded-reference guard in
`KycConnector.mapCallbackResult` (0038) cannot tell them apart either, because both parks hold the
same applicant ID.

Still to confirm in the sandbox:

- The documentation read does not state that a duplicate `externalUserId` answers `409`.
  `SumsubClient.createApplicant` already relies on that answer and parses the existing
  applicant's ID from its description.
- Whether Veriff's `endUserId` groups sessions into the one record that Story 2.8's last
  criterion checks.
- That an applicant `onHold` takes new documents and a new check. The documentation lists
  `onHold` only among the states that refuse `moveToLevel`.

## Alternatives

| Option                                                                                                   | Why not                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep the onboarding ID as `externalUserId`, store a customer→applicant map and reuse the applicant by ID | Introduces a second identifier the product owner ruled out on 2026-11-24, and Sumsub would still name the applicant after the first onboarding  |
| Keep correlating by the ID the provider echoes                                                           | With the customer ID echoed, it no longer names an onboarding; the story's third criterion asks for the stored reference instead                |
| Encode both IDs in `externalUserId` (`customerId:onboardingId`)                                          | Still one applicant per onboarding, which is what the story removes                                                                             |
| The latest submission owns the applicant and the earlier onboarding's park is marked superseded          | Needs a new superseding mechanism, and the earlier onboarding waits until an operator acts on it. Not chosen by the product owner on 2026-12-07 |
| Move a reused applicant to the step's level automatically                                                | Imposes a choice the product owner left to the consumer on 2026-12-08                                                                           |
| A new applicant for a customer finally rejected earlier                                                  | Needs a second identifier, which the product owner ruled out on 2026-11-24; whether to allow it depends on the organisation                     |
| One applicant per customer and Sumsub level                                                              | Two onboardings on the same level still collide, and the documentation does not say that one `externalUserId` may hold several applicants       |

## Consequences

- A migration adds one index; dropping it and the lookup reverses the correlation change. Sumsub
  applicants created under customer IDs stay so — that half is not reversible.
- `KycCallbackEvent.onboardingId` becomes optional for a provider that echoes a customer ID.
- A reused Sumsub applicant keeps the `fixedInfo` of its first onboarding; whether a later
  onboarding updates it is not decided here.
- An abandoned onboarding parked at a provider blocks its customer's next verification there until
  an operator rejects it. Automatic expiry is Story 4.13, not built yet. The product owner accepted
  this on 2026-12-07.
- An onboarding in a retry blocks the customer the same way, until the person resubmits or an
  operator rejects it. The retry check is not per connector: a retry at Veriff also blocks Sumsub.
- A finally rejected customer's onboarding does not end by itself: it stays on the KYC step with
  `KYC_APPLICANT_FINALLY_REJECTED` until the consumer or an operator rejects it.
- Story 2.8's criterion that a second waiting onboarding "keeps waiting undisturbed" is met by
  never letting it wait: the second submission is refused instead.
- A customer linked after the verification step ran (a `create-customer` step placed later) is not
  linked at the provider. That onboarding behaves as today.
