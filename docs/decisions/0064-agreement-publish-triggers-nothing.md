# 0064. Publishing an agreement version triggers nothing; `expectedVersion` guards the publish

- **Status:** Accepted
- **Date:** 2026-12-07
- **Tags:** agreements, api, webhooks, admin-panel
- **Supersedes:** [0013](0013-versioned-agreements.md), its publish fan-out only
- **Superseded by:** —

## Decision

`POST /v1/admin/agreements` adds the next version of a family, moves the family's current pointer
to it and writes one `agreement.version_published` audit row. It touches no onboarding.

1. **No fan-out.** A publish no longer links the new version as `pending` to onboardings that accepted
   an older one (completed ones included), writes no `agreement.linked` audit row with origin
   `version_published`, and sends no `onboarding.agreement_pending` webhook. The response drops
   `linkedOnboardings`.
2. **Re-consent is the consumer's.** The consumer decides when to ask again: today through the
   operator's manual link `POST /v1/onboardings/:id/agreements`, whose webhook stays; a consent-only
   workflow is planned (Story 1.7, not built).
3. **`expectedVersion`.** The body accepts an optional integer `expectedVersion` ≥ 1, the version this
   publish must produce (`1` means only a new family). A different next version answers
   `409 AGREEMENT_VERSION_MISMATCH` with `key`, `expectedVersion` and `currentVersion`. The check
   runs before the type comparison, and a mismatch found after the insert rolls the transaction back.
4. **Unchanged.** Submit-time acceptance, the `outdated` status in `onboarding_agreement_statuses`,
   and rows already stored.

## Context

[0013](0013-versioned-agreements.md) made a publish link every onboarding behind the new version and
notify each one's webhook. The story 1.7 scope session (2026-11-07, owner Rafał Kucharski) agreed
that "publishing a new version triggers nothing by itself; the consumer decides when to run
re-consent". Story 1.6 adds a publish dialog to the admin panel, which makes publishing a one-click
act by a designer, so a publish that writes a link, an audit row and an outbox row per onboarding
(completed ones included) is no longer acceptable. Two designers can also publish the same family
at once, and the second would silently produce a version the dialog never showed.

## Alternatives

| Option                                                 | Why not                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Keep the fan-out, add the panel dialog                 | Contradicts the story 1.7 agreement; one click would notify every customer's consumer, completed onboardings included  |
| Fan out only to onboardings that are not yet completed | Still decides for the consumer when re-consent happens; the engine cannot know what the consumer wants                 |
| Fan out behind an opt-in flag on the publish           | A second mode to document and test for a behaviour the consumer can already get from the manual link                   |
| No version guard                                       | A concurrent publish yields an unexpected version, and "New agreement" on a taken key reads as an unrelated type error |

## Consequences

Breaking for consumers that relied on publish-time `onboarding.agreement_pending` or on
`linkedOnboardings`: today their replacement is the manual link; a consent-only workflow is planned
(Story 1.7). An onboarding behind
the current version reads `outdated` but holds no link to it, so nothing pushes it to re-consent.
The CHANGELOG states the break. `expectedVersion` is optional, so callers that omit it keep today's
behaviour. Reversible: restoring the fan-out is a code change with no schema impact, but a consumer
that adapted would have to adapt again. If consumers ask for a push after all, an on-demand
"outdated customers" query or webhook is the follow-up.
