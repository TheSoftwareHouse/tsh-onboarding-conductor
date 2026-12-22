---
id: authentication
title: Authentication
sidebar_label: Authentication
description: Which routes need a credential, how the onboarding flow is keyed by an organisation API key, how an operator's session and permissions are checked, and how provider callbacks are verified.
---

→ Three audiences, three postures. The onboarding flow requires an organisation API key from your backend, the admin surface requires an operator's session cookie and the permission its route names, and a provider callback is verified with the HMAC recipe its connector adapter declares. The engine's own notifications to your back end are signed too.

## The onboarding flow requires an organisation API key

Your backend authenticates `POST /v1/onboardings`, `GET /v1/onboardings/{id}/state`, `POST /v1/onboardings/{id}/submit`, `POST /v1/onboardings/{id}/documents` and `POST /v1/onboardings/{id}/documents/{documentId}/complete`, plus the reads `GET /v1/onboardings/{id}/result` and `GET /v1/onboardings/{id}/documents/{documentId}`, with an organisation API key in the `x-api-key` header. An organisation admin creates the key in the admin panel under Admin → API keys; its value is shown once, so store it at creation.

```http
x-api-key: <organisation API key>
```

A missing, blank, unknown, revoked or disabled key all answer the same way, so a caller cannot tell which one it sent:

```bash
$ curl -i -X POST http://localhost:3000/v1/onboardings \
    -H 'Content-Type: application/json' -d '{"workflowId":"base"}'
HTTP/1.1 401 Unauthorized
Content-Type: application/json; charset=utf-8

{"code":"API_KEY_REQUIRED","message":"A valid organization API key is required."}
```

A key-store outage currently answers the same `401 API_KEY_REQUIRED`, so it cannot be told apart from a bad key. `503 AUTH_UNAVAILABLE` is the engine's answer only when the key check itself fails unexpectedly.

The key belongs to one organisation, and an onboarding started with it belongs to that organisation. An onboarding of another organisation answers exactly like one that does not exist: `404 ONBOARDING_NOT_FOUND` on the state and submit routes, `404 DOCUMENT_UPLOAD_NOT_FOUND` on the document upload routes, and `404 ONBOARDING_NOT_FOUND` or `404 DOCUMENT_NOT_FOUND` on the two reads. [Reading an onboarding](/guides/reading-an-onboarding) shows them.

Keep the key on your backend or BFF. The engine's CORS policy does not allow the `x-api-key` header, so a browser cannot send it, and a key shipped in a front end is public. Your front end talks to your backend, which calls the engine. The onboarding id remains the handle for one onboarding; do not log it or put it in analytics.

With `ADMIN_AUTH_ENABLED=false`, which the engine refuses when `NODE_ENV=production`, the check is skipped. `POST /v1/onboardings` creates the onboarding in the default organisation; the other routes are unscoped and serve any onboarding by id. Webhooks, health, `GET /v1/openapi.json` and the admin routes are not affected.

## Admin routes require a session

Every route under `/v1/admin/` and the operator routes on onboardings (`GET /v1/onboardings`, `GET /v1/onboardings/export`, `GET /v1/onboardings/{id}`, `GET /v1/onboardings/{id}/transitions`, `GET /v1/onboardings/{id}/agreements`, `POST /v1/onboardings/{id}/pending-connector/reconcile` and the manual review decision `POST /v1/onboardings/{id}/review/{action}`) carry the `adminSession` security requirement: a session cookie, `better-auth.session_token` (`__Secure-better-auth.session_token` over HTTPS), set by the engine's sign-in endpoints under `/v1/auth`. The cookie is `httpOnly` and `SameSite=Lax`, and a session lasts seven days.

```http
Cookie: better-auth.session_token=<session cookie>
```

There is no bearer token, and an API key never signs in: organisation API keys authenticate the onboarding flow only, and the admin routes still need an operator session. A service calling admin routes needs an operator account of its own. A browser front end must be served from, or be same-site with, the engine and send credentials; the engine answers cross-origin calls only for `ADMIN_PANEL_ORIGIN`.

### Who may sign in

Accounts are by invitation only: `POST /v1/auth/sign-up/email` for an address with no pending invitation is refused, whether or not the address is known.

```json
{ "message": "Sign-up is by invitation only." }
```

The first account, a superadmin, is created from `AUTH_SUPERADMIN_EMAIL` and `AUTH_SUPERADMIN_PASSWORD` on a fresh deployment; with sign-in on, the engine refuses to start while no active superadmin exists and the pair is unset, or names an existing account that is not an active superadmin. That account must replace the configured password at its first sign-in: until `POST /v1/auth/change-password` succeeds, `GET /v1/admin/session` answers `"passwordChangeRequired": true`, every other admin route answers `403` `ADMIN_PASSWORD_CHANGE_REQUIRED`, and every sign-in endpoint except reading the session, changing the password and signing out answers `403` `PASSWORD_CHANGE_REQUIRED`. The new password must differ from the configured one: the same password answers `403` `PASSWORD_UNCHANGED`. A password reset through the mailed link satisfies it too. The deployment has one organization, and every superadmin is an `admin` member of it, so the superadmin invites operators into it; the invitation mail carries a link to `/accept-invitation/{invitationId}` on the engine's own origin, where the invitee signs up with a name and a password, or signs in, and accepts. Microsoft sign-in, when the deployment enables it, follows the same invitation rule.

A password is not enough on its own: an account that is no super admin, belongs to no organization and holds no pending invitation cannot sign in, which is how removing the last membership deactivates a person. `POST /v1/auth/sign-in/email` with the right password answers `403` and creates no session; an admin who invites the address again lets it sign in.

```json
{
  "code": "NO_ORGANIZATION_ACCESS",
  "message": "Your account has no access to any organization."
}
```

### Two-factor authentication

Two-factor authentication (an authenticator app, TOTP) is optional: each operator turns it on or off for their own account, in the admin panel's Account page or through the calls below. No admin route refuses an operator for not having it. A Microsoft sign-in never asks for an engine code; require multi-factor authentication in the Microsoft tenant instead.

These calls turn it on for an account that has no TOTP yet. The first request's response carries the session cookie, and every later request sends it back.

```bash
$ curl -i -c cookies.txt -X POST http://localhost:3000/v1/auth/sign-in/email \
    -H 'Content-Type: application/json' -H 'Origin: http://localhost:5173' \
    -d '{"email":"root@example.com","password":"<password>"}'
HTTP/1.1 200 OK
set-cookie: better-auth.session_token=<session cookie>; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax

{"redirect":false,"token":"<session token>","user":{"name":"Superadmin","email":"root@example.com","emailVerified":false,"image":null,"createdAt":"2026-11-16T11:21:32.636Z","updatedAt":"2026-11-16T11:21:32.636Z","twoFactorEnabled":false,"role":"superadmin","banned":false,"banReason":null,"banExpires":null,"id":"XzyBG9xz0rFya8U8qU0GXtdpXt2vrcxn"}}

$ curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/v1/auth/two-factor/enable \
    -H 'Content-Type: application/json' -H 'Origin: http://localhost:5173' \
    -d '{"password":"<password>"}'
{"method":"totp","totpURI":"otpauth://totp/dev:root%40example.com?secret=<secret>&issuer=dev&digits=6&period=30","backupCodes":["<ten backup codes>"]}

$ curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/v1/auth/two-factor/verify-totp \
    -H 'Content-Type: application/json' -H 'Origin: http://localhost:5173' \
    -d '{"code":"<six digits from the authenticator>"}'
```

`totpURI` is what an authenticator app scans as a QR code, and `backupCodes` are shown once. The `issuer` is the deployment's `ENVIRONMENT_NAME`. The verify call returns `200` and a fresh session cookie. From then on a password sign-in no longer returns a session directly; it asks for a code:

```bash
$ curl -i -c cookies.txt -X POST http://localhost:3000/v1/auth/sign-in/email \
    -H 'Content-Type: application/json' -H 'Origin: http://localhost:5173' \
    -d '{"email":"root@example.com","password":"<password>"}'
HTTP/1.1 200 OK
set-cookie: better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax
set-cookie: better-auth.two_factor=<challenge cookie>; Max-Age=600; Path=/; HttpOnly; SameSite=Lax

{"twoFactorRedirect":true,"twoFactorMethods":["totp"]}
```

Send the code to `POST /v1/auth/two-factor/verify-totp` with that challenge cookie, within ten minutes, to receive the session. Repeated wrong codes lock the account temporarily; that lockout is better-auth's own. `POST /v1/auth/two-factor/disable` with `{"password":"<password>"}` turns it off again.

### Permissions

Authorization is by organization. An operator belongs to organizations as an `admin` or a `manager`, and the session has one active organization (the oldest one they belong to, until they switch). Each route names the permission it needs, and the operator's role in the active organization must hold it. A platform `superadmin` holds every permission and is also an `admin` member of every organization, kept so by the engine; their membership follows the platform role, so changing or removing it from the organization is refused with `403` `SUPERADMIN_MEMBERSHIP`. There is no `owner` and no `member` role: a request that sends `role: "owner"` or `role: "member"` is refused with `400` `Role not found: <role>`.

| Role                   | Holds                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization `admin`   | Every permission below                                                                                                                                                                                                                                                       |
| Organization `manager` | `onboarding:read`, `onboarding:review`, `onboarding:export`, `workflow:read`, `workflow:write`, `workflow:publish`, `agreement:read`, `agreement:write`, `customer:read`, `customer:write` and `settings:read`; no `connector`, `encryption`, `audit` or `apiKey` permission |
| Platform `superadmin`  | Every permission below, in any organization or none; an `admin` member of every organization                                                                                                                                                                                 |

| Permission                                                       | Routes                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `onboarding:read`                                                | The onboarding list, one onboarding, its transitions and its agreements                                                                       |
| `onboarding:export`                                              | `GET /v1/onboardings/export`                                                                                                                  |
| `onboarding:review`                                              | The manual review decision and the pending-connector reconcile                                                                                |
| `workflow:read`                                                  | Workflow and step-type reads, and `POST /v1/admin/workflows/compile`                                                                          |
| `workflow:write`                                                 | Creating, editing, deleting and forking drafts, and choosing a step's connector                                                               |
| `workflow:publish`                                               | `POST /v1/admin/workflows/{workflowId}/versions/{version}/publish`                                                                            |
| `connector:read`                                                 | The connector settings reads                                                                                                                  |
| `connector:write`                                                | Writing and clearing a connector's settings                                                                                                   |
| `encryption:read`                                                | `GET /v1/admin/encryption`                                                                                                                    |
| `encryption:write`                                               | Choosing the rotation schedule, creating keys and re-encrypting                                                                               |
| `audit:read`                                                     | `GET /v1/admin/audit`                                                                                                                         |
| `agreement:read`                                                 | `GET /v1/admin/agreements` and `GET /v1/admin/agreements/:key/versions`; with `workflow:read`, `/:key/workflows`                              |
| `agreement:write`                                                | Publishing an agreement version                                                                                                               |
| `customer:read`                                                  | `GET /v1/admin/customers` and `GET /v1/admin/customers/{id}`                                                                                  |
| `customer:write`                                                 | `PATCH /v1/admin/customers/{id}`                                                                                                              |
| `settings:read`                                                  | `GET /v1/admin/organization/settings`                                                                                                         |
| `settings:write`                                                 | `PATCH /v1/admin/organization/settings`                                                                                                       |
| `apiKey:create`, `apiKey:read`, `apiKey:update`, `apiKey:delete` | Creating, listing, updating and revoking the organization's API keys, through `/v1/auth/api-key/*` (better-auth's endpoints, not `/v1/admin`) |

### Refusals

A refused request carries a `code` and a `message`:

| Status                    | `code`                           | When                                                                                                                           |
| ------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `401 Unauthorized`        | `ADMIN_SESSION_REQUIRED`         | No session cookie, or it is expired or revoked. Sign in again.                                                                 |
| `403 Forbidden`           | `ADMIN_PERMISSION_MISSING`       | The role holds no such permission, or the session has no active organization. Signing in again cannot fix this; ask an admin.  |
| `403 Forbidden`           | `ADMIN_PASSWORD_CHANGE_REQUIRED` | The operator signed in with the password from the deployment's configuration and has not replaced it yet. Change the password. |
| `503 Service Unavailable` | `AUTH_UNAVAILABLE`               | The engine could not reach its authentication store, so the session was never judged. Retry.                                   |

```json
{ "code": "ADMIN_SESSION_REQUIRED", "message": "Sign in to continue." }
```

```json
{
  "code": "ADMIN_PERMISSION_MISSING",
  "message": "Your account does not have the permission this action needs."
}
```

The sign-in endpoints answer with their own bodies. A wrong password is `401` `{"message":"Invalid email or password","code":"INVALID_EMAIL_OR_PASSWORD"}`. An organization `manager` calling `GET /v1/admin/connectors` gets `403 ADMIN_PERMISSION_MISSING`, while `POST /v1/admin/workflows/{workflowId}/versions/{version}/publish` passes the permission check (for an unknown workflow it answers `404 WORKFLOW_NOT_FOUND`). Removing or banning the last active superadmin is refused with `403` `{"code":"LAST_SUPERADMIN","message":"At least one active superadmin must remain."}`.

Every decision, granted or refused, is written to the audit log with the operator's user id, email, platform role and active organization, and the permission a refusal lacked, so the trail answers who read admin data and not only who was turned away. Changes made through the sign-in endpoints themselves (invitations, roles, removals, bans, password changes and resets, two-factor switches, organizations) each write one `auth.*` row naming the operator who made them, and a refusal from those endpoints writes an `auth.permission_missing` row naming the path and the error code. Removing a member from an organization also ends that user's sessions.

### What the signed-in operator may do

`GET /v1/admin/session` needs only a valid session and answers with the caller's own identity and the permissions their role in the active organization holds. The admin panel uses it to hide what would answer `403`. It applies no superadmin rule: a superadmin with no active organization gets `"permissions": []`, and the panel treats the platform role separately. In an active organization a superadmin is an `admin` member, so the answer lists `"organizationRole": "admin"` and the admin permissions. Organization management statements (`member:update`, `invitation:create` and so on) are listed beside the engine's.

```bash
$ curl -s -b cookies.txt http://localhost:3000/v1/admin/session
{
  "userId": "r7sDiNEVGwGpOlCQZxKGSSHbpbPIKslY",
  "email": "21bab27e-e7d6-4dd9-a07e-972ba1eb434b@e2e-operator.test",
  "platformRole": null,
  "organizationId": "nHNCwkj3mhPH1asf2x450wcpNAcnQJHj",
  "organizationRole": "manager",
  "permissions": [
    "onboarding:read",
    "onboarding:review",
    "onboarding:export",
    "workflow:read",
    "workflow:write",
    "workflow:publish",
    "agreement:read",
    "agreement:write",
    "customer:read",
    "customer:write",
    "settings:read"
  ]
}
```

The same manager calling `GET /v1/admin/connectors` gets `403`. The workflow editor's connector picker reads `GET /v1/admin/connectors/options` instead, which needs `workflow:read` and returns only each connector's `id`, `name`, `type` and `configured`:

```json
{
  "code": "ADMIN_PERMISSION_MISSING",
  "message": "Your account does not have the permission this action needs."
}
```

:::note Local runs
`ADMIN_AUTH_ENABLED=false` switches the guard off so a fresh clone runs without a session. It is a local-only setting: the engine refuses it when `NODE_ENV=production`.
:::

:::note Examples
The `NO_ORGANIZATION_ACCESS` body was captured on 2026-11-30 from `admin-auth.e2e-spec.ts`. The sign-in requests and responses were captured from a local stack run on 2026-11-16 with `ADMIN_AUTH_ENABLED=true`. The `GET /v1/admin/session` and `GET /v1/admin/connectors` bodies were captured on 2026-11-27 from the engine's end-to-end spec `admin-auth.e2e-spec.ts` (a throwaway manager in a throwaway organization, formatted here); its permission list, `settings:read` included, was confirmed on 2026-12-09 by the same spec, which asserts the manager's exact list. Secrets are replaced by placeholders in angle brackets.
:::

## Provider callbacks are signed

`POST /v1/webhooks/{providerKey}/callback` is authenticated before anything else happens to the request. The connector adapter declares the recipe (which headers carry the signature and timestamp, the digest algorithm, the encoding, the tolerated clock skew) and the engine verifies it over the raw request body, byte for byte as the provider sent it. The signing secret is a connector setting stored beside the connector's other credentials, never an environment variable.

A refused callback answers `ASYNC_CALLBACK_SIGNATURE_INVALID` with one of two statuses: `401` when the caller is at fault (missing, malformed or mismatched signature, timestamp outside tolerance), `503` when the engine's own configuration is the gap (no signing secret stored, no callback recipe declared). The split matters because providers treat `401` as permanent and stop redelivering; `503` keeps their retry budget alive until an operator closes the gap.

Providers that do not sign at all must be listed in `CONNECTOR_CALLBACK_UNSIGNED_TYPES` before production accepts their callbacks, and a listed connector deserves a network or source-address allowlist in front of the route.

## Notifications to your back end are signed

The webhooks the engine posts to `CLIENT_WEBHOOK_BASE_URL` and the `http_customer_data` post carry the Standard Webhooks headers `webhook-id`, `webhook-timestamp` and `webhook-signature`, made with your organisation's signing secret. An admin reveals and rotates the secret in the admin panel under Admin → API keys. [Verifying notifications](../guides/verifying-notifications) shows how to check a delivery and refuse an old one.
