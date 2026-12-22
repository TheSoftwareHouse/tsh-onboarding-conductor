# 0059. Agreements are organisation-wide and unlinked from workflows

- **Status:** Accepted
- **Date:** 2026-12-02
- **Tags:** agreements, workflows, persistence, migrations, api
- **Supersedes:** [0028](0028-identity-and-version-tables.md), its choice to keep `agreements.workflow_id` declared for future scoping
- **Superseded by:** [0077](0077-keys-and-file-workflows-belong-to-each-organisation.md), its point 5 (`uq_agreements_key` unchanged) only

## Decision

An agreement family is organisation-wide, and any workflow may require any of them by `key`; no
stored link between an agreement and a workflow exists. `agreements.workflow_id` and
`fk_agreements_workflow` are dropped.

1. **Migration `0007_drop_agreements_workflow_id`** drops the foreign key, then the column. It
   refuses to run if any row holds a value, so a hand-written link is never discarded silently.
   `down` restores the nullable column and the foreign key (`ON DELETE SET NULL`).
2. **A draft publish refuses an unpublished key.** `WorkflowDraftsService.publish` resolves the
   draft's declared agreement keys inside its transaction and answers
   `409 AGREEMENT_NOT_PUBLISHED`, naming the first missing key in declaration order, with the code
   and body an onboarding start uses. Nothing is stored and the draft stays a draft. Publishing
   the agreement and sending the same request again succeeds. The status differs from the start's
   `503` because the caller differs: the operator publishing a draft can publish the agreement,
   while a start's caller cannot, so for it the engine is misconfigured, as with
   `CONNECTOR_NOT_CONFIGURED`. `409` is the engine's status for "fix that state, then resend",
   as `ENCRYPTION_DISABLED` already uses it.
3. **Boot warns and never refuses.** After startup the engine logs one warning per unpublished
   key, naming the workflows that declare it. The built-in EEA workflows declare agreements and are
   published before anyone can publish an agreement, so a refusal would stop every fresh install.
4. **Onboarding start, the compile route, `onboarding_agreements` and the version tables do not
   change.** Both version tables stay.
5. **Organisation scoping stays with Story 1.3.** No agreement lookup filters by organisation and
   `uq_agreements_key` is unchanged (ADR 0054 §4: no query filters by organization yet).

## Context

ADR 0028 added `agreements.workflow_id` as a nullable foreign key because the requester's target
model named scoping an agreement family to one workflow. Nothing ever wrote it; it is null on every
row. The 2026-11-06 call (decision 8, project knowledge base
`docs/product/discovery-2026-11-06-planned-tasks-catch-up-part-2.md`, "Agreements: versioned,
organisation-wide, unlinked from workflows") settled the opposite: agreements are organisation-wide,
any workflow may operate on any agreement, and a link to workflows makes no sense. Story 1.4 (project
knowledge base `docs/epics/01-organisations/04-any-workflow-can-require-any-agreement-of-the-organisation.md`)
asks that only the agreement-to-workflow link go.

Workflows already reference agreements by `key` alone. Before this record a missing key surfaced
only when a customer started an onboarding, long after the workflow was published.

## Alternatives

| Option                                                  | Why not                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Keep the column until a scoping feature needs it (0028) | The product decision rules scoping out; a column nothing writes invites a reader to assume it means something      |
| Refuse at boot when a published workflow misses a key   | The built-in EEA workflows are loaded before any agreement can be published, so a fresh engine would never start   |
| Check at the compile route                              | The compile route stays a pure document check; the panel's publish click is where the operator can act on the miss |
| A new error code for the publish refusal                | One code, one meaning: "publish the agreement and the same request succeeds"; only the status follows the caller   |
| `503` on publish, as at start                           | Says "the server is down, retry": gateways and clients retry it for nothing and it counts against 5xx alerts       |
| `422` on publish                                        | The document is valid and compiles; the problem is another resource's state. The engine answers `422` nowhere      |
| `400` on publish                                        | The route's `400`s mean "fix the document"; this one means "fix the agreement", and the status should say so       |

## Consequences

The schema no longer allows a per-workflow agreement. Bringing scoping back needs a new decision and
a new column.

A published workflow can still declare a key with no published version, either from files at boot or
because an agreement was never published; its onboarding starts fail with `503` until one is, and the
boot warning names it.

A draft that declared an unpublished key published before; it now answers `409` until the agreement
exists. That is a contract change for API callers publishing drafts, and the panel shows it as a toast
naming the key.

Migration `0007` needs a stop-then-start deploy: an instance still running the previous release
selects `agreements.workflow_id` and fails every agreement read once a new instance has dropped it.

Reversing this means re-adding the column and foreign key by migration `0007`'s `down`; no data is
lost, since every row held null.
