# 0077. Admin requests act on the current organisation, keys are per organisation, and file workflows exist in every organisation

- **Status:** Accepted
- **Date:** 2026-12-18
- **Tags:** persistence, organizations, multi-tenancy, api, workflows, migration
- **Supersedes:** [0028](0028-identity-and-version-tables.md), its `agreements.key UNIQUE` only; [0059](0059-agreements-unlinked-from-workflows.md), its point 5 (`uq_agreements_key` unchanged) only
- **Superseded by:** —

## Decision

Every admin request acts on the session's active organisation, and workflow and agreement keys are unique per organisation, not globally. This implements point 4 of [0054](0054-engine-data-belongs-to-an-organization.md) and does not amend it.

1. **The current organisation of an admin request** is `request.adminSession.activeOrganizationId`. With auth off, or when the session has none, it is the default organisation (0054), as [0074](0074-consumer-routes-require-the-organisation-api-key.md) does for consumer routes. One param decorator resolves it, and services receive it as `organizationId`.
2. **Another organisation's record answers as an unknown one.** A workflow, agreement, onboarding or customer of another organisation is `404` with the code an unknown id gets. A `409` key conflict can only come from the caller's own organisation.
3. **Keys are unique per organisation.** Migration `0021` replaces `uq_workflows_key` and `uq_agreements_key` with `UNIQUE (organization_id, key)` on each table. Two organisations can both hold `eea-kyc`. Its `down` refuses while a key repeats across organisations. Every lookup by key takes the organisation; lookups that already hold an onboarding resolve the definition by version id.
4. **Workflows shipped as files (built-in, fixtures, users) are published into every organisation.** The boot sweep publishes them into each row of `auth."organization"`, and an organisation created later gets them from a better-auth hook. The cross-document `sourceKey` rule is checked per organisation.
5. **Agreements are not seeded.** A new organisation publishes its own; until then start answers `503 AGREEMENT_NOT_PUBLISHED`, as for any workflow whose agreement is missing ([0059](0059-agreements-unlinked-from-workflows.md)).
6. **Unchanged.** Connectors, connector settings, encryption keys and the webhook outbox stay global (0054), and the audit log gets its organisation in Story 8.4. [0055](0055-one-organization-in-the-mvp.md) still forbids creating organisations through the panel; this record only makes the engine correct once a second one exists.

## Context

Story 1.3 requires the admin view to show only the current organisation's data. 0054 gave the tables an owner column but filtered nothing, and left `uq_workflows_key` and `uq_agreements_key` global. 0028 declared the agreement key `UNIQUE`, and 0059 left `uq_agreements_key` for this story. With a global key, a second organisation cannot own `eea-kyc`, and creating it would answer `409`, which reveals that another organisation has it.

MCP scoping waits for Stories 12.1 and 12.2, which land the MCP on the admin API this story scopes.

## Alternatives

| Option                                                          | Why not                                                                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Keep keys globally unique and filter reads only                 | A second organisation cannot own a key another holds, and a `409` leaks that the other organisation has it     |
| File workflows only in the default organisation                 | Any other organisation starts empty and cannot onboard anyone before an operator authors each workflow         |
| Copy file workflows once, at organisation creation, not at boot | A workflow file changed or added after that never reaches existing organisations                               |
| Seed agreements into every organisation, as for file workflows  | Agreement text is legal copy each organisation must own and publish; a seeded one could be accepted unreviewed |
| Check `sourceKey` across all organisations                      | Couples organisations: one's document could block another's publish                                            |
| `403` for another organisation's record                         | Tells the caller the record exists; 0074 already answers `404` for consumer routes                             |

## Consequences

Every repository and registry method that finds a family by key gains an `organizationId` parameter, and each admin controller method passes it on. The migration is reversible only while no key repeats across organisations.

Every boot publishes the file workflows once per organisation, so boot time and `workflows` rows grow with the number of organisations. An organisation created after boot depends on the hook; one created while the engine is down gets its copies at the next boot.

The boot is shared: a file that conflicts with one organisation's stored workflow, a duplicate `sourceKey` within one organisation, or a stored definition that no longer validates stops the engine for every organisation. Boot failures must be isolated per organisation before more than one runs ([0055](0055-one-organization-in-the-mvp.md)).

`sourceKey` is unique within one organisation, but connectors stay global (0054), so organisations that share a `sourceKey` share one provider account and the provider cannot tell them apart. The connector settings get an organisation owner before more than one organisation runs ([0055](0055-one-organization-in-the-mvp.md)).

A superadmin sees one organisation at a time; the cross-organisation customer query is Story 1.8. With auth off, everything acts on the default organisation, as today.

Reversing this means restoring the global constraints, which refuses once two organisations share a key, and removing the organisation parameter from the lookups.
