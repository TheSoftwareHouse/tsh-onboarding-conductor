# 0064. Agreements are accepted only in workflow steps; publishing a version triggers nothing

- **Status:** Accepted
- **Date:** 2026-12-11
- **Tags:** agreements, api, webhooks, admin-panel
- **Supersedes:** [0013](0013-versioned-agreements.md), its publish fan-out and its out-of-flow link,
  accept route and `onboarding.agreement_pending` event (choices 3, 4 and 9), and its rule that a
  submit records the family's latest version
- **Superseded by:** —

## Decision

An acceptance is recorded in one place only: the submit of a workflow step that declares the family.
Asking an existing customer again is a workflow run, and publishing a version touches no onboarding.

1. **No fan-out.** `POST /v1/admin/agreements` adds the next version of a family, moves the family's
   current pointer and writes one `agreement.version_published` audit row. It no longer links the
   new version to onboardings that accepted an older one, writes no `agreement.linked` row with
   origin `version_published`, and sends no webhook. The response drops `linkedOnboardings`.
2. **No consent outside a workflow.** `POST /v1/onboardings/:id/agreements` (the operator's link),
   `POST /v1/onboardings/:id/agreements/:agreementId/accept` (the public accept) and the
   `onboarding.agreement_pending` event are removed, with `AGREEMENT_NOT_FOUND`, which only they
   answered.
3. **Asking again is a consent-only workflow** (Story 1.7). The consumer starts it for the existing
   customer: a `requires-existing` root and one step bound to the family, its acceptance field
   limited to `true`. The acceptance lands on a new onboarding; the customer's agreements list keeps
   every version accepted, in whichever onboarding.
4. **`expectedVersion`.** The publish body accepts an optional integer `expectedVersion` ≥ 1, the
   version this publish must produce (`1` means only a new family). A different next version answers
   `409 AGREEMENT_VERSION_MISMATCH` with `key`, `expectedVersion` and `currentVersion`. The check
   runs before the type comparison, and a mismatch found after the insert rolls the transaction back.
5. **A submit accepts the version linked at start.** The declaring step's submit records the
   highest version of the family this onboarding is linked to, and the family's current version
   only when it holds no link. A version published mid-flow is not what this onboarding asked
   for, so it reads `outdated` once accepted, and the consumer catches the customer up with a
   consent-only workflow.
6. **Unchanged.** Start-time links, `GET /v1/onboardings/:id/agreements`, the
   per-onboarding status in `onboarding_agreement_statuses`, and rows already stored. The outbox
   constraint still admits `onboarding.agreement_pending`, so rows written earlier still deliver.

## Context

[0013](0013-versioned-agreements.md) made a publish link every onboarding behind the new version and
notify each one's webhook, and kept an operator link plus an unauthenticated accept route for the
out-of-flow case. The story 1.7 scope session (2026-11-07, owner Rafał Kucharski) agreed that
"publishing a new version triggers nothing by itself; the consumer decides when to run re-consent",
and the intent brief scopes re-consent as "a consent-only workflow for an existing customer".
Story 1.6 makes publishing a one-click act in the admin panel, so a publish that writes a link, an
audit row and an outbox row per onboarding (completed ones included) is no longer acceptable. Two
designers can also publish the same family at once, and the second would silently produce a version
the dialog never showed.

Story 1.7 showed that the engine already runs a consent-only workflow end to end. Next to it the
out-of-flow path is a weaker contract: the customer's front end learns of the owed version only from
one webhook, because the public `/state` says nothing about agreements and the per-onboarding read is
operator-only; the accept route records consent without the step, its field rules or the designer's
screen; and the acceptance lands on an old, finished onboarding instead of a run of its own.

0013 had a submit record the family's latest version, because recording the start version would
leave an onboarding `outdated` with no pending link, recoverable only through the link route. With
publishing one click in the panel, that rule records consent to a version the onboarding never
asked for, during every flow in progress, and leaves its start link `pending` for good. A
consent-only run now does what the link route did, so the start version can stand.

## Alternatives

| Option                                                 | Why not                                                                                                                                            |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep the fan-out, add the panel dialog                 | Contradicts the story 1.7 agreement; one click would notify every customer's consumer, completed onboardings included                              |
| Fan out only to onboardings that are not yet completed | Still decides for the consumer when re-consent happens; the engine cannot know what the consumer wants                                             |
| Keep the link and accept routes beside the workflow    | Two ways to record consent, one of them bypassing the step's rules and invisible on the public state                                               |
| Keep only the accept route                             | It also accepts versions linked at start, so a front end could skip the declaring step's own field                                                 |
| Keep recording the latest version on submit            | Records consent to a version the flow never asked for and leaves the start link `pending`; one panel click does it to every onboarding in progress |
| No version guard                                       | A concurrent publish yields an unexpected version, and "New agreement" on a taken key reads as an unrelated type error                             |

## Consequences

Breaking for API consumers that publish expecting `onboarding.agreement_pending` or
`linkedOnboardings`, or that call the link or accept routes: their replacement is a consent-only
workflow started for the customer. The CHANGELOG states the break. The admin panel calls none of the
removed routes.

The status stays per onboarding, so a customer's older onboarding keeps reading `outdated` after they
accept the new version in a consent-only run, and `GET /v1/onboardings?agreementStatus=outdated` no
longer answers "which customers are behind". A status per customer, derived across all their
onboardings, is the follow-up that answers it; until it exists the customer's agreements list
(`GET /v1/admin/customers/:id/agreements`) is the reliable read.

`expectedVersion` is optional, so callers that omit it keep today's behaviour. Reversible: restoring
the fan-out or the routes is a code change with no schema impact, but a consumer that adapted would
have to adapt again.
