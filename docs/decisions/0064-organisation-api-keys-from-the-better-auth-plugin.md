# 0064. Organisation API keys from the better-auth plugin

- **Status:** Accepted
- **Date:** 2026-12-09
- **Tags:** security, api, audit, persistence, admin-panel
- **Supersedes:** —
- **Superseded by:** —

## Decision

An organisation's API keys are created, listed and revoked through the `@better-auth/api-key` plugin, owned by the organisation and managed by its admins in the admin panel. The engine writes no key generation, hashing or verification of its own. Nothing yet checks a key on a consumer route: that is Story 4.2.

1. **One plugin configuration.** `better-auth.factory.ts` registers `apiKey([{ configId: 'organization', references: 'organization', defaultPrefix: 'osk_', rateLimit: { enabled: false }, enableSessionForAPIKeys: false, maximumNameLength: 64, keyExpiration: { disableCustomExpiresTime: true } }])`, with `@better-auth/api-key@1.7.25` loaded through `load-better-auth.ts` like `better-auth` itself.
   - `references: 'organization'` makes the key belong to the organisation, so the plugin checks the caller's member role in it on every key endpoint.
   - `osk_` echoes the `osk_live_…` scheme of the original specification, so a leaked key is recognisable.
   - Names may be up to 64 characters (the panel's limit; the plugin's default is 32), and a client-supplied expiry is refused.
   - Rate limiting is off: the plugin's default of 10 requests a day would throttle consumer traffic once routes verify keys.
   - Key sessions are off: a key never becomes an operator session on `/v1/admin/*` or `/v1/auth/*`.
2. **Only organisation `admin`s hold `apiKey:*`.** `apiKey: create | read | update | delete` is in `ADMIN_PERMISSION_STATEMENTS`, granted to `admin` and to no other role, so a `manager` gets `403` on list, create and delete and `GET /v1/admin/session` (0056, point 2) lists the permissions for the panel. The panel's **API keys** page (`/api-keys`, Admin group) requires `apiKey:read`. It calls the plugin's routes through better-auth's own client (`authClient.$fetch`), not the plugin's `apiKeyClient`. Only the engine depends on `@better-auth/api-key`, because a panel dependency makes pnpm bind `better-call`'s optional `zod ^4` peer to the panel's `zod@3`, which splits the workspace onto two copies of `@better-auth/core`.
3. **Revoke is delete.** `POST /v1/auth/api-key/delete` removes the row, so the key stops verifying at once. The call must send `configId: 'organization'` with `keyId`; without it the plugin answers `400`. The audit row is the lasting record of who revoked what and when.
4. **Key changes are audited.** `auth.api_key_created`, `auth.api_key_updated` and `auth.api_key_revoked` (entry type `success`, resource type `api_key`) are mapped in the `hooks.after` audit of 0056, point 7. Metadata is the key's `name`, `start` and `organizationId`, plus `enabled` on an update that set it, never the key. The delete response holds only `{ success }`, so `hooks.before` reads the key's `name`, `start` and organisation before the revoke removes the row, the way a revoked session's owner is read. A successful list or get is a read and writes no row; a refused one is security evidence like any other refusal, so a `403` on `/api-key/list` and `/api-key/get` is written as `auth.permission_missing`, as on create, update and delete.
5. **Migration `0009` creates `auth."apikey"`**, ported from the plugin's 1.7.25 schema with its camelCase columns. It stores a hash of the key (`key`) and a short non-secret `start`; the plain value exists only in the create response. `referenceId` is a standalone foreign key to `auth."organization"` with `ON DELETE CASCADE` (0027); organisations are never deleted (0055), so the cascade only keeps the table consistent.
6. **Enforcement is Story 4.2.** No engine route requires a key yet, and `x-api-key` on `/v1/admin/session` answers `401`.

## Context

Epic 4 asks the organisation's admin to manage the keys that consumer systems will present, with the value shown once, managers excluded and every action audited. better-auth is already the engine's identity layer, with an organisation role model, a permission check on `apiKey:*`-style statements, and the audit hooks of 0056, so its plugin covers generation, hashing, listing and deletion. Verification on consumer routes is a separate story and needs a guard design of its own.

## Alternatives

| Option                                     | Why not                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Hand-rolled keys, hashing and verification | Security-critical code the plugin already provides and maintains; a second implementation to audit and keep current                    |
| Revoke as disable (`enabled = false`)      | The developer chose delete: the key is gone at once, and the audit row keeps the history, so a retained row adds nothing to look after |
| Keys that act as admin sessions            | A leaked key would call `/v1/admin/*` as an operator; the epic excludes service identities, so `enableSessionForAPIKeys` stays off     |
| User-owned keys                            | A key would leave with the person who made it; the consumer integration belongs to the organisation, so `references: 'organization'`   |
| The plugin's default rate limit            | 10 requests a day would block a consumer once routes verify keys                                                                       |

## Consequences

A leaked key cannot read or change anything through the admin API; it does nothing until Story 4.2 adds a guard. Rotation is create-new plus revoke-old, and keys have no expiry or per-key scope. The panel offers no rename or disable, but `POST /v1/auth/api-key/update` lets an admin rename a key or set `enabled: false`; such a key stays listed, no longer verifies and shows as **Disabled** on the panel's page, and the `auth.api_key_updated` row records the `enabled` it set.

The plain key is shown once, in the create response and the panel's component state. It is not in the list, the audit log or the database; a lost key is revoked and replaced.

The panel's section follows `apiKey:read`, so a role granted that permission later sees it without a code change. A revoked key's row is gone, but its revoke row still names its label, start and organisation.

`@better-auth/api-key` is a second dependency on better-auth's release train: it is pinned to the version `better-auth` is, and its schema changes arrive as new migrations written by hand, never through `better-auth migrate`. The plugin writes `lastRequest` and `requestCount` on every verification, which Story 4.2 may need to revisit.
