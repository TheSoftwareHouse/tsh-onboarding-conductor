# 0065. Organization default for keeping the local record

- **Status:** Accepted
- **Date:** 2026-12-09
- **Tags:** organizations, customers, persistence, api, admin-panel, audit, security
- **Supersedes:** —
- **Superseded by:** —

## Decision

Each organization has one setting, `localRecord`, that says what the Conductor keeps after a
send-customer-data step: `full` ("keep the full record") or `essentials` ("keep essentials only").
It lives in a new engine table, `organization_settings`. An organization without a row reads as
`full`. An `admin` changes the setting; a `manager` can only read it.

1. **Engine-owned table.**
   - `public.organization_settings`: `organization_id TEXT PRIMARY KEY`, a foreign key to
     `auth."organization"("id")` with `ON DELETE RESTRICT`; `local_record TEXT NOT NULL DEFAULT 'full'`
     with `CHECK (local_record IN ('full', 'essentials'))`, as the existing migrations constrain
     status columns; plus `updated_at`.
   - The engine's `'full'` fallback and the column default name the same value and must change
     together.
   - `OrganizationSettingsEntity` declares the foreign key as a relation to the read-only
     `OrganizationEntity`, as 0027 and `test/foreign-keys.e2e-spec.ts` require.
   - The engine writes only to this table and never to `auth."organization"`, so better-auth
     stays the only writer there (0054).
2. **No row means `full`.**
   - The migration creates the table and inserts no rows.
   - A read for an organization without a row returns `full`. The first write upserts the row.
   - A fresh install and an organization added later therefore both start with "keep the full
     record". The product owner set that default on 2026-11-19.
3. **New permission resource `settings`.**
   - `ADMIN_PERMISSION_STATEMENTS` gains `settings: ['read', 'write']`.
   - `admin` holds both actions, and `manager` holds `read` only.
   - The name is not `organization`. `buildOrganizationStatements` spreads the engine's
     statements over better-auth's, and better-auth already defines
     `organization: ['update', 'delete']`. An engine `organization` key would silently replace
     the library's.
   - The session and roles endpoints from 0056 list the new resource.
4. **Two admin routes.**
   - `GET /v1/admin/organization/settings` is guarded by `settings:read` and answers
     `{ localRecord }`.
   - `PATCH /v1/admin/organization/settings` is guarded by `settings:write`. It takes
     `{ localRecord }`, which is validated against the two values and answers `400` otherwise, and it
     answers with the stored settings.
   - Both routes act on the default organization through `OrganizationsRepository.getDefaultId`,
     as the customers routes do, until Story 1.3 resolves the current organization (0054).
5. **Audited change.**
   - A `PATCH` that changes the value writes one `organization.settings_changed` audit row with
     entry type `success`.
   - The actor is the operator, the resource type is a new
     `ORGANIZATION_SETTINGS_RESOURCE_TYPE = 'organization_settings'` with the organization's id, and the metadata is
     `{ setting: 'localRecord', from, to }`.
   - The row is written in its own transaction after the settings write commits, the same way
     `logConnectorSettingsChange` works.
   - A `PATCH` that leaves the value unchanged writes no row.
6. **Panel.**
   - The Organization page gains a "Customer data" section behind `settings:read`, which shows
     the current value.
   - The control that changes it renders only with `settings:write`. A `manager` sees the value as
     text, because the panel hides controls an operator may not use rather than disabling them
     (§12 of `docs/IMPLEMENTATION.md`).
7. **The contract for Story 3.3.**
   - The setting is resolved at run time, as `step override ?? organization default`.
   - The default is never copied into a workflow definition. A step with no explicit choice
     follows the organization's current setting.
   - Story 3.3 decides whether the value is read once at onboarding start or when the step
     runs. This record does not.
   - 3.1 delivers only the setting and its reads. Nothing is dropped until 3.3 exists.

## Context

Story 3.1 asks for an organization-wide choice between keeping the full local record and keeping
the essentials only. Send-customer-data steps use it unless the step overrides it. It says
"keep the full record" on a fresh install, and a manager can read it but not change it. Story 3.3
then requires that "a send step with no explicit choice WHEN it runs THEN the organisation default
applies". That makes the setting a run-time input, not an authoring-time copy.

The engine has no per-organization settings yet. `auth."organization"` is better-auth's table:
under 0054 the engine maps it read-only and never writes it, and its `metadata` column is
better-auth's free-form `TEXT`. Neither engine role permission covers organization settings:
`manager` lacks `connector`, `encryption` and `audit`, and holds everything else.

The developer chose the engine-owned table, a `settings` resource, and an audit row in the
connector-settings style on 2026-12-09.

## Alternatives

| Option                                                               | Why not                                                                                                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Store it in `auth."organization".metadata` through better-auth's API | Untyped `TEXT` with no database constraint, and the engine would depend on better-auth's metadata format     |
| A column on `auth."organization"` via better-auth `additionalFields` | Makes the engine a second writer of a better-auth table, against 0054                                        |
| A permission resource named `organization`                           | Overwrites better-auth's own `organization` statements in `buildOrganizationStatements`                      |
| A narrower `customer-data` resource                                  | Declined by the developer: the next organization setting would need yet another resource                     |
| Seed a row per organization in the migration                         | An organization added later would need a hook as well; "no row means `full`" covers both cases with one rule |
| Copy the default into each send step when the designer adds it       | Story 3.3 applies the default at run time, so a later change of policy would miss existing workflows         |
| Show the `manager` a disabled control                                | The panel hides controls an operator may not use; the value is shown as text instead                         |
| No audit row                                                         | Declined by the developer: a change of data-retention policy has to be traceable to the operator             |

## Consequences

- A client's retention policy is one switch, set once per organization and read by every send
  step that does not override it.
- Changing it affects every future onboarding whose send step has no explicit choice. Whether it
  also affects onboardings already running depends on when Story 3.3 reads the value.
- A `manager` sees the policy but cannot change it.
- The new `settings` resource changes the permissions that the session and roles endpoints
  return: `settings:read` and `settings:write` for an `admin`, `settings:read` for a `manager`.
  The two new routes change the OpenAPI document, so `pnpm openapi:generate` runs in the
  implementation.
- `AUDIT_ACTION_ENTRY_TYPES` gains `organization.settings_changed`, and the audit vocabulary gains
  the `organization_settings` resource type.
- If the audit write fails after the settings write commits, the change stands untraced. This
  matches the connector settings.
- Another foreign key crosses from `public` into `auth`, with the same upgrade risk that 0054
  names.
- Reversing this means dropping the table, the routes, the resource and the panel card.
  Audit rows already written stay.
