# 0070. The customer's essentials are always kept

- **Status:** Accepted
- **Date:** 2026-12-14
- **Tags:** customers, persistence, kyc, workflows, ddl-schema, api, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

The customer's essentials are their ID, external ID, accepted agreements with versions, document
expiry and list of onboardings. They are kept in rows that the local-record drop of
[0069-local-record-per-send-step.md](./0069-local-record-per-send-step.md) never touches. The one
essential missing today, the document expiry, becomes an encrypted column on the customer. It is
filled from the last approved KYC verdict when that onboarding finishes. Steps of a later workflow
can read the essentials through the connector execution context and through a new `customer` leaf
in a transition's `when`.

1. **The rows the drop leaves alone already cover four of the five essentials.**
   - The ID and external ID live in `customers`.
   - The accepted agreements live in `onboarding_agreements`, joined to `agreement_versions`.
   - The onboardings list lives in `onboardings`.
   - The drop clears only `onboardings.context` and documents. After a drop, the admin routes
     `GET /v1/admin/customers/:id`, `/:id/agreements` and `/:id/onboardings` still return these
     rows.
   - The set of essentials is exactly these five values. A sixth needs a new record.
2. **Storage (D1): `customers.document_expiry`, an encrypted `jsonb`.**
   - The value is `{ "expiresAt": "YYYY-MM-DD" }` or `{ "termless": true }`, and a null column
     means unknown.
   - Both new columns use `createEncryptedJsonTransformer`, as `onboardings.context` does. This
     follows the rule in
     [0068](./0068-mandatory-encryption-under-an-operator-supplied-master-key.md) that a column
     added later that holds a customer's personal data uses the same transformer.
   - A KYC verdict arrives on a callback while the onboarding is still running. The customer may
     not exist yet, because `create-customer` can come after the KYC step. So the value first
     waits in a second column of the same type, `onboardings.document_expiry`, and the finishing
     transaction copies it to the customer.
   - Neither column is part of `context`, so the drop clears neither.
3. **Which expiry counts (D2): the last approved KYC, identity documents only.**
   - Only an `approved` verdict sets `onboardings.document_expiry`. A later approved verdict in the
     same onboarding overwrites it.
   - The verdict must also stay `verified`. When the identity guard rewrites an approval to
     `human_review`, because the verified last name or date of birth does not match the declared
     identity or is missing, the expiry is dropped, even if a human later approves. The document may
     not be the customer's, and `recordDocumentExpiry` copies on any terminal state, `manual.reject` included.
   - Only identity documents count. For Sumsub these are `idDocType` `ID_CARD`, `PASSPORT`,
     `DRIVERS` and `RESIDENCE_PERMIT`; selfies and proof of address are ignored. Veriff returns one
     document.
   - A document with `termless: true` yields `{ termless: true }`. When several documents count,
     the earliest `validUntil` wins, and the result is termless only when every document is
     termless.
   - When the onboarding reaches any terminal state (`completedAt` becomes non-null) with a
     `customerId` and a non-null value, the value is written to the customer. The value from the
     onboarding that finished last wins, even when its date is earlier.
   - An approved verdict with no date and no termless document leaves the customer's earlier value
     in place.
4. **How the expiry travels from the provider.**
   - The `approved` variant of `KycVerdict` gains an optional
     `documentExpiry: { expiresAt: string } | { termless: true }`.
   - Sumsub reads `info.idDocs[]` from the `/resources/applicants/{id}/one` response. The
     provider already fetches it with `findApplicant` on every completed review.
   - Veriff reads `verification.document.validUntil` from the decision that `VeriffClient` already
     parses.
   - The kernel puts the value on `ConnectorExecutionResult` as a side channel, next to
     `customerDataDeliveries`. It never enters `KycCallbackSubmission`, `submittedData`, `context`
     or audit metadata, because those are copied verbatim into the audit log (`kyc-contract.ts`).
   - `OnboardingsService.submit` writes the value to `onboardings.document_expiry` inside the
     submit transaction.
5. **Both finishing paths copy the value, before the drop.**
   - In `submit()` and in `manualReview()`, `recordDocumentExpiry` runs after
     `acceptDeclaredAgreements` and before `dropLocalRecordIfDue`, so the drop stays the last
     write.
   - It updates the customer under `lockCustomerVerification`, which `submit` already takes and
     `manualReview` will take too.
   - It writes one audit row, `customer.document_expiry_recorded`, with `{ onboardingId }` only
     and never the value.
6. **Steps of a later workflow can read the essentials (D3).**
   - `ConnectorExecutionContext` gains `documentExpiry` (the shape above, or null) and
     `acceptedAgreementKeys: readonly string[]`. Both are read from the customer's rows when a
     connector step runs.
   - `EXECUTION_TEMPLATE_KEYS` gains two scalar keys:
     - `documentExpiresAt`, null when the value is unknown or termless;
     - `documentTermless`, a boolean.

     The agreement keys are a list, and a template renders only scalars, so they have no template
     key.

   - The condition schema in `@tsh/ddl-schema` gains a `customer` leaf:
     - `{ customer: 'documentExpiry', isSet: boolean }`: set means a date or termless.
     - `{ customer: 'documentValidDays', gte | gt | lte | lt: number }`: whole days from the
       evaluation date to the expiry. Termless counts as unbounded, so `gte`/`gt` are true and
       `lte`/`lt` are false. Unknown is false.
     - `{ customer: 'agreementAccepted', key: string }`: true when the customer accepted any
       version of that agreement.
   - Like the score leaf ([0008](./0008-onboarding-scoring.md)), the leaf is legal only in a
     transition's `when`, and the validator refuses it anywhere else.
     - A field's `when` is also evaluated by `Step.describe` for the public state route, outside
       the submit transaction. A customer leaf there would have no snapshot to read, and would
       reveal customer data through which fields the public state shows.
     - A scoring rule's `when` runs inside `evaluate` and could take the leaf. The story needs
       routing only, so allowing it there is left to a later record.
   - `Workflow.evaluate` and `Workflow.evaluateManual` both receive a snapshot of the customer's
     essentials, loaded inside the submit or manual-review transaction under the customer lock.
     That is why the leaf routes the same way on a `manual.*` transition as on any other. While
     there is no customer, every `customer` leaf is false except `isSet: false`.
   - Mapping other customer data into `fieldMapping` stays with Story 2.4.
7. **Read side (D4): the admin API and the panel.**
   - `CustomerResponseDto` gains a nullable `documentExpiry: { expiresAt: string | null; termless:
boolean }`, so `GET /v1/admin/customers` and `GET /v1/admin/customers/:id` both return it.
   - `CustomerDetailsHeader` shows the date, or "No expiry" when termless, or "Not known" when the
     value is null.
   - A consumer customer route is Story 4.9's.
8. **Schema.** Migration `0017_document_expiry` adds the two nullable `jsonb` columns under
   `lock_timeout`. A nullable column without a default changes only the catalogue and rewrites no
   rows.
9. **The encryption sweep covers both columns.** `EncryptionSweepService` re-seals the new
   columns with `onboardings.context` and the `audit_log` payload columns. `onboardings` now has
   two marker columns, `context` and `document_expiry`, and a row is pending when either holds
   plain JSON or, during an operator's re-encryption, an envelope on a source key. One marker on
   `context` would miss a row whose expiry stayed sealed under an older key while `save()`
   rewrote only `context`. `customers` is a source of its own, marked by `document_expiry`. A
   `NULL` column is never pending, so a customer with no recorded expiry is neither pending nor
   counted in `progress.total`. Migration `0017` adds a partial plaintext index on each new
   column, so the steady-state probe stays free; a re-encryption's key-id lookup on the new
   columns is a scan, as it is on `audit_log`.

## Context

Story 3.4 has three requirements:

- A customer whose local record was dropped is still read with their IDs, agreements with versions,
  document expiry and onboardings.
- A KYC step's document expiry is stored on the customer when the onboarding completes.
- The essentials are available to the steps of a later workflow.

Story 2.7 shows "Not known" for the document expiry until this story ships
([0062](./0062-customer-detail-reads.md)).

`acceptDeclaredAgreements` runs on every submit, for the step being submitted, before the drop. So
an agreement is stored when the step that collects it is submitted, not when the onboarding
finishes. `manualReview` takes a trigger and no data, so it cannot set an `acceptedWhen` marker
and has nothing to accept.

Today no adapter reads a document expiry. Sumsub's `info` block and Veriff's `document` object are
fetched, but only the last name and date of birth are used. The KYC callback submission is closed
and audited verbatim, so it cannot carry a document attribute. A connector step reaches only
`customerId` and `customerExternalId`, and conditions read only the onboarding's `context` and
scores. There is no public customer route: every customer read is under `/v1/admin/customers`.

The provider field names come from the providers' public API documentation, checked on 2026-12-14,
and have not been tested against a live account:

- Sumsub documents `validUntil` and `termless` in the `idDocs` array. It says that "Get ID
  verification results" returns the same structure as the `idDocs` of "Get applicant data", but it
  does not show `idDocs` inside the `/one` response itself. If a live `/one` response lacks them,
  the adapter switches to `GET /resources/applicants/{id}/info/idDocs`.
- Veriff documents `verification.document.validUntil` as a nullable date. Extracting it from a
  driving licence needs a feature that Veriff enables per integration.
- Sumsub sandbox access is still missing (Story 2.8, AC5).
- The documentation does not say whether `idDocs` still lists an identity document that a later
  attempt replaced. If it does, the replaced document's earlier date wins. The record was accepted
  with this unchecked; a live check settles it, and a different answer changes the adapter only.

So the implementation tests against the documented shapes, and a missing or unparseable date reads
as unknown, never as an error.

The developer took D1 to D4 on 2026-12-14, together with the encryption of both columns, the
identity-document filter and the termless rule.

## Alternatives

| Option                                                         | Why not                                                                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A separate `customer_essentials` or `customer_documents` table | Extra schema and joins for one value; a new record can move it to a table if the essentials grow            |
| A plain `date` column                                          | The expiry describes a person's identity document, and 0068 requires new personal-data columns to be sealed |
| Carry the expiry in `KycCallbackSubmission` or `context`       | That data is audited verbatim, and the drop clears `context` before a later workflow can read it            |
| Write the expiry to the customer when the verdict arrives      | The customer may not exist yet, and the story stores the expiry when the onboarding completes               |
| Let any finished onboarding's expiry win, rejected ones too    | A rejected verification would replace a date an approved one confirmed                                      |
| Clear the expiry when an approved verdict carries none         | A provider that does not return the date would erase a known one                                            |
| Every `idDocs` entry, earliest date                            | Selfies and proof of address would set the date                                                             |
| Treat termless as no date                                      | A document that never expires would keep an old date, and `documentValidDays` would route it as expiring    |
| Seed the essentials into `context` at start                    | Mixes customer data with collected data, is cleared by the drop, and leaks into audited submissions         |
| Execution context only, no condition leaf                      | A workflow could not route on an expired document or a missing agreement without an HTTP call               |
| The `customer` leaf wherever a `field` leaf is legal           | A field's `when` feeds the public state outside the submit transaction; scoring has no need for it yet      |
| A consumer `GET /v1/customers/:id` now                         | API-key authentication is still in review (PR #140), and Story 4.9 owns consumer reads                      |

## Consequences

- After a drop, the customer detail still shows the IDs, agreements with versions, onboardings and,
  once an approved KYC has finished, the document expiry.
- A customer verified before this change, or by a provider that returns no date, shows "Not known"
  until their next approved KYC finishes.
- So does a customer whose approval went to `human_review` through the identity guard, even when a
  human approved it. Every `documentValidDays` comparison is false for them, so a follow-up workflow
  routes them as it would a customer with no known document. Recording the expiry only on
  `manual.approve` would need its own decision.
- The expiry is sealed, so SQL cannot filter customers by it. A later "documents expiring this
  month" report needs its own decision.
- The `customer` leaf changes the raw and normalized condition types and the workflow JSON schema.
  Existing definitions have no such leaf and are unaffected. `docs/EXTENDING.md` documents the leaf
  and the KYC provider port's new optional `documentExpiry`.
- An evaluation or connector call that has a customer reads that customer's rows once per submit.
  Without a customer, nothing is read.
- `documentValidDays` depends on the evaluation date, so the same onboarding can route differently
  on a later day. That is intended for an expiring document.
- `CustomerResponseDto` changes, so `pnpm openapi:generate` runs in the implementation.
  `docs/IMPLEMENTATION.md` replaces its "stored nowhere until Story 3.4" note.
- The field names come from documentation only. A live check against Sumsub and Veriff stays open
  until sandbox access exists. A different shape would be fixed in the adapter alone.
- The sweep covers the two new columns (point 9), so an operator's re-encryption moves their
  values off a key about to be retired, like every other encrypted column.
- Dropping the two columns and the leaf reverses this. The stored expiries are lost, and a workflow
  that uses the leaf stops loading.
