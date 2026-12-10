# 0065. Keep or drop the local record per send step

- **Status:** Proposed
- **Date:** 2026-12-10
- **Tags:** customers, workflows, persistence, audit, security
- **Supersedes:** —
- **Superseded by:** —

## Decision

A `send-customer-data` step can set `localRecord` to `full` or `essentials`. When an onboarding
that has an acknowledged `essentials` send finishes, the engine drops that onboarding's collected
data and uploaded documents and keeps only the essentials. While the onboarding runs, nothing is
dropped. This completes the contract in point 7 of
[0064-organization-local-record-default.md](./0064-organization-local-record-default.md), which
resolves `step override ?? organization default` and leaves open when the value is read.

1. **Read at send (D1).**
   - When a delivery is acknowledged, the engine resolves `step choice ?? organization default`
     inside the submit transaction and freezes it in the new column
     `customer_data_deliveries.local_record`. The value is also added to the
     `customer_data.delivered` audit metadata as `localRecord`.
   - A later change of the organization setting does not affect sends already made.
   - A failed send throws, the submit rolls back and no row exists, so nothing is dropped on its
     account.
2. **Any `essentials` wins (D2).** If at least one acknowledged delivery of the onboarding
   resolved to `essentials`, the record is dropped.
3. **This onboarding only (D3).** A drop clears the onboarding's own `context` and its uploaded
   documents. The customer's other onboardings are untouched. Erasing a whole customer is a
   separate feature.
4. **Finish means any terminal state (D4).** `approved`, `rejected` and `invalid` all count. The
   drop happens when `completedAt` becomes non-null, in `submit()` or in `manualReview()`.
5. **The choice travels as a root-level declaration.**
   - The authored config gains an optional `localRecord`. The compiler emits a root
     `localRecords: { step, localRecord }[]` that names the compiled step, as `create-customer`
     reaches the root `customer`. The normalizer and validator carry it through, and the
     validator refuses an unknown `step`, one without a `customer_data_delivery` connector, and a
     duplicate.
   - The engine reads it with `Workflow.findStepLocalRecord(stepName)`, which mirrors
     `findStepAgreements`.
   - `LOCAL_RECORD_VALUES`, `LocalRecord` and `DEFAULT_LOCAL_RECORD` move to `@tsh/ddl-schema`, so
     the step option and the organization setting cannot drift apart.
6. **The drop is the last write of the finishing transaction.**
   - `dropIfDue` runs after `recordCustomerDataDeliveries`, `acceptDeclaredAgreements` (which
     reads the `acceptedWhen` markers from `context`) and `logAppliedContinuation`. Clearing
     `context` earlier would lose an agreement accepted on the finishing step.
   - It sets `context = {}` (the database CHECK requires an object), sets the new
     `onboardings.local_record_dropped_at` and writes one value-free audit row,
     `customer_data.local_record_dropped`, with `{ documentCount }`.
7. **Documents are erased after commit.**
   - An object delete cannot be rolled back, so `eraseDocuments` runs once the transaction has
     committed. A rolled-back submit therefore never loses files while keeping the record.
   - For each document it deletes the staged and the final object, then sets the new
     `onboarding_documents.erased_at`. A failure on one document writes
     `customer_data.document_erase_failed` (`failed`, `{ documentId }`) in its own transaction and
     the next document is still erased. An erase failure never fails the request.
   - There is no retry. Rows with `erased_at IS NULL` on a dropped onboarding are the backlog for
     a retry built with the engine's first scheduler.
8. **The encryption sweep re-reads under lock.** `EncryptionSweepService` reads `context` and
   later writes it back. A drop committing between the two would be undone. The sweep now
   re-reads each row under `FOR NO KEY UPDATE`, the lock `lockAndRefreshPreflight` takes, and
   transforms the value it holds at that moment. A dropped row is not skipped: it converges to the
   target key state as the encrypted form of `{}`.
9. **Read side.** `CustomerOnboardingDataResponseDto` gains `localRecordDroppedAt`, and the
   customer detail shows a note that the data was sent on instead of "No data collected."
10. **Schema.** Migration `0011_local_record_drop` adds the three columns and a `NOT VALID` CHECK
    on `local_record`, with `lock_timeout`. Migration `0012_validate_local_record_check`
    validates it.

## Context

Story 3.3 requires that a send step can keep or drop the local record, that the choice survives
while the workflow runs, that a step without a choice follows the organization default, and that a
failed send drops nothing. Story 2.7 AC4 requires the customer detail to say so.

Compiled steps carry no step type and no config, and the compiled schema is strict, so the choice
needs a carrier that reaches the engine without a change to every step. Story 3.1 deliberately
left the moment of reading the default open. Reading it at send makes the outcome of an
onboarding reproducible from its own rows.

Collected values exist in more places than `context` and documents. The audit metadata of
`webhook.inbound_callback_applied` and `onboarding.pending_connector_reconciled` keeps
`submittedData` (`logAppliedContinuation`). "Only the essentials remain" is therefore true with
that exception until the erasure stories (Epic 4) remove those copies. `otp_challenges` hold code
hashes only.

The developer took D1 to D4 on 2026-12-10.

## Alternatives

| Option                                                   | Why not                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Carry the choice in the connector declaration's `config` | Leaks a non-adapter concern into adapter input, and has to be merged into every fallback entry               |
| A new compiled-step property                             | Changes every step's strict schema for one step type                                                         |
| Read the organization default at onboarding start        | The step could run days later under a different policy than the operator sees                                |
| Read the organization default at finish                  | A change of the setting after a send would rewrite the outcome of a send already made                        |
| The last acknowledged send decides                       | One earlier `essentials` send would be overridden by a later `full` one, keeping data its step asked to drop |
| Drop on the `essentials` send itself                     | Later steps, retries and a fallback adapter would lose the data (AC2)                                        |
| Drop only on `approved`                                  | A rejected or invalid onboarding would keep data the client asked not to hold                                |
| Delete the objects inside the transaction                | A rollback after the delete would keep the record and lose the files                                         |
| Skip dropped rows in the encryption sweep                | The batch query would select them on every pass and the sweep would stall                                    |
| Erase the whole customer                                 | Belongs to the erasure stories; it would remove the customer's other onboardings                             |

## Consequences

- A designer sets the choice per step, and an organization sets a default for the rest. A step's
  own choice and the organization default are both frozen at send.
- An onboarding with a finished `essentials` send has `context = {}`, a `local_record_dropped_at`
  and documents with `erased_at`. The customer detail shows the essentials and the note.
- A failed object delete leaves the file in storage with `erased_at` null and a
  `customer_data.document_erase_failed` audit row. Nothing retries it until the scheduler exists,
  so an operator must treat that row as an open task.
- The `submittedData` copies in audit metadata remain after a drop (see Context). Epic 4 removes
  them.
- The sweep takes a row lock for each row it writes. It uses the same lock as
  `lockAndRefreshPreflight`, so a drop and a sweep write serialize.
- The new `localRecords` root key changes the compiled and normalized workflow definitions and
  their JSON schema. Existing definitions have none and read as an empty list.
- The `customer_data.delivered` metadata and the customer-data response change, so
  `pnpm openapi:generate` runs in the implementation.
- Dropping the three columns reverses the schema, and loses the data they hold.
