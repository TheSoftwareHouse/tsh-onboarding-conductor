# 0076. The seeded superadmin changes its password first, and the engine needs one to start

- **Status:** Accepted
- **Date:** 2026-12-16
- **Tags:** security, admin-panel, api, persistence, configuration
- **Supersedes:** —
- **Superseded by:** —

## Decision

This record extends point 4 of [0053](./0053-better-auth-for-admin-authentication.md), which seeds
the first superadmin from the environment.

1. **The engine needs a superadmin to start.** With admin auth on, `SuperadminSeedService` throws
   at bootstrap when no non-banned superadmin exists and `AUTH_SUPERADMIN_EMAIL` /
   `AUTH_SUPERADMIN_PASSWORD` are unset, and when the email already belongs to a user who is not an
   active superadmin, such as a banned one; the seed never promotes an existing account. Worker-only processes and auth-off deployments skip the
   check, as they skip the seed. The check runs at bootstrap and not in `validateConfig()`, because
   it depends on the database.
2. **The seeded account must replace its password before anything else.**
   - Storage: `auth."user"."mustChangePassword"`, a `BOOLEAN NOT NULL DEFAULT FALSE` column added by
     migration `0020`. It is a better-auth `additionalFields` entry with `input: false`, and the seed
     sets it through `createUser`'s `data`.
   - Engine routes: while the flag is set, `AdminSessionGuard` answers
     `403 ADMIN_PASSWORD_CHANGE_REQUIRED` on every admin route except an `AnyRoleAdminRoute()` one.
     `GET /v1/admin/session` reports `passwordChangeRequired`.
   - better-auth endpoints: `findEndpointGuardRefusal` answers `403 PASSWORD_CHANGE_REQUIRED` on
     every endpoint except `/get-session`, `/change-password` and `/sign-out`. Without this, the
     flagged superadmin could still invite users or change roles, because those endpoints never pass
     the guard.
   - Clearing: a successful `/change-password` clears the flag; one whose new password equals the
     current one answers `403 PASSWORD_UNCHANGED`, since better-auth checks only the current
     password and the length. A password reset clears it too, since it sets a password only its
     owner knows.
   - Panel: the panel shows a change-password screen instead of the app while the flag is set.
3. **Only the seed sets the flag.** Users who accept an invitation choose their own password.
   Superadmins seeded before migration `0020` start unflagged.
4. **Two-factor stays opt-in**, as 0053 point 5 says. The product owner confirmed it on 2026-12-16,
   and the epic's exclusion of two-factor authentication is to be corrected in the knowledge base.

## Context

Story 5.1 asked for a default password that must be changed at the first sign-in. The engine has no
built-in default: the operator puts the first password in the environment. On 2026-12-16 the product
owner kept the variables and asked that the change at first sign-in stays required, because that
password sits in the deployment's configuration. Sign-up is invite-only and only a member can
invite. Without a superadmin, a deployment that started without the pair could never be signed in
to. The product owner confirmed the same day that such a start should fail.

## Alternatives considered

- **Requiring the pair in `validateConfig()` whenever auth is on.** Rejected, because it would keep
  a password in the environment for the life of the deployment, after it has stopped being the
  account's password.
- **Blocking only in `AdminSessionGuard`.** Rejected, because better-auth's `/admin/*` and
  `/organization/*` endpoints bypass it.
- **Forcing the change for passwords an admin sets through `/admin/create-user`.** Not built:
  nothing in the panel sets someone else's password today. It can reuse the flag if that changes.

## Consequences

- An upgraded deployment whose superadmins were all banned or removed, and whose environment no
  longer carries the pair, now fails to start until the pair is set again.
- Every better-auth call made with a session costs one extra session read, to check the flag.
- The e2e environment sets a test seed pair, so suites that boot on an empty auth schema start.
