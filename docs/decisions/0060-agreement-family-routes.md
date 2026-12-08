# 0060. `GET /v1/admin/agreements` lists agreement families; versions and referencing workflows sit under `/:key`

- **Status:** Accepted
- **Date:** 2026-12-03
- **Tags:** agreements, admin-panel, api
- **Supersedes:** —
- **Superseded by:** —

## Decision

`GET /v1/admin/agreements` lists agreement families, one row per `key`, and the per-version listing
moves to `GET /v1/admin/agreements/:key/versions`. A third route,
`GET /v1/admin/agreements/:key/workflows`, lists the workflows that reference the key. This mirrors
[0032](0032-admin-workflows-list.md): the family list at the root, the detail collections under the
key. All three need `agreement:read`; `/:key/workflows` also needs `workflow:read`, because it returns
workflow ids, names, revisions and step ids. All three are paginated like every admin list.

1. **Family list.** Ordered by `key`, filterable by `search` (case-insensitive substring over `key`,
   `%`/`_`/`\` escaped) and `type`. A row is `key`, `type`, `currentVersion` (the version
   `agreements.current_version_id` names, or `null`), `versionCount`, `usedByCount` (workflows, not
   revisions) and `lastPublishedAt`.
2. **Versions.** Ordered by version, newest first; each item is the existing agreement response plus
   `current`.
3. **Referencing workflows.** A workflow references a key when any of its non-retired revisions,
   drafts included, declares it. The scan reads each revision's raw stored `definition.agreements`,
   because a draft is stored uncompiled and normalizing it may throw. An entry counts when it is an
   object with a string `key`; a malformed entry is skipped, never an error. Only the registry's
   active scopes are read. Each item carries the workflow's revisions with status and the step that
   accepts the agreement.
4. **Unknown key.** Both `:key` routes answer `404 AGREEMENT_FAMILY_NOT_FOUND`, distinct from
   `AGREEMENT_NOT_FOUND`, which names an unknown version id. A key that does not match
   `AGREEMENT_KEY_PATTERN` answers `400 VALIDATION_ERROR`.
5. **Several permissions on one route.** `@AdminRoute` takes one or more permissions and grants the
   route only when the operator's role holds all of them, checked in one better-auth `hasPermission`
   call (its default `AND`). A refusal's `auth.permission_missing` row lists them comma-separated in
   `requiredPermission` (`agreement:read,workflow:read`). This extends
   [0053](0053-better-auth-for-admin-authentication.md)'s one permission per route.
6. **Unchanged.** `POST /v1/admin/agreements` and the public agreement routes keep their contracts.
   No organisation filter yet (Story 1.3; [0054](0054-engine-data-belongs-to-an-organization.md) §4).
   Story 1.3 must scope the family list, the family lookup and the reference scan by organisation,
   or `usedByCount` counts other organisations' workflows.

## Context

Story 1.5 puts an Agreements screen in the panel: every family with its current version and the
workflows that use it. The only list the engine had returned every version as a flat row, so a
family view meant grouping client-side across pages, and nothing answered which workflows require a
key. [0059](0059-agreements-unlinked-from-workflows.md) removed the stored agreement-to-workflow
link, so the only source for "used by" is the key each workflow document declares. The agreed shape
(2026-12-03) follows the Workflows list, which already separates the family list from a family's
versions.

## Alternatives

| Option                                                             | Why not                                                                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| A separate `/v1/admin/agreement-families` resource, root list kept | Breaks nothing, but splits one concept across two resources unlike workflows (0032); consistency was chosen over the break        |
| Group versions into families in the panel                          | Pagination counts versions, not families, and `usedByCount` still needs the engine                                                |
| Count only published revisions as references                       | A draft that declares a key already depends on it; the designer needs to see that before publishing, and 0059 refuses the publish |
| Read references from the compiled document                         | A draft that fails normalization would vanish from the list, hiding exactly the workflows that need attention                     |
| Persist declared keys at save and publish time                     | A schema change and a backfill for a list the catalogue size does not yet justify                                                 |

## Consequences

`GET /v1/admin/agreements` no longer returns versions: an API caller reading them there breaks.
In-repo callers (the e2e support, the manual KYC scripts) move to `/:key/versions` in the same
change, and the CHANGELOG states the break. An unpublished key answers `404` on `/:key/versions`.

`usedByCount` and `/:key/workflows` read every non-retired stored revision of the active scopes on
each request and paginate the references in memory. Persisting declared keys is the fix if workflow
counts grow.

Because the scan reads raw documents, a workflow whose entry has a non-string `step` is listed with
`step: null`, and a malformed entry is silently absent rather than reported.

The `AgreementsModule` to `WorkflowsModule` import stays; the module boundary between the two is
still open and this record does not settle it.

Reversing means moving the versions listing back to the root, a contract change for every caller
that moved.
