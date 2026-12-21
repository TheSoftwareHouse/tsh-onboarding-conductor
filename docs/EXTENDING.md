# Extending the engine

Most extension happens in JSON rather than TypeScript. Reach for code only when the declarative
route genuinely cannot express what you need — the engine's runtime has no connector categories and
one kind of step, so there is less to hook into than you might expect.

**Step types are the exception, and they are an authoring layer rather than a runtime one.** A
workflow is written as typed steps — that is the only form a document takes — and they compile to
the one step shape the engine runs before anything validates them, so the engine still only ever
sees that shape. See [Author a workflow with step types](#author-a-workflow-with-step-types) and
[Add a step type](#add-a-step-type).

This document assumes you have the local stack running; see the [README](../README.md).

## Contents

- [Definition scopes: built-in, fixtures, users](#definition-scopes-built-in-fixtures-users)
- [Add a workflow](#add-a-workflow)
- [Collect acceptance of an agreement](#collect-acceptance-of-an-agreement)
- [Author a workflow with step types](#author-a-workflow-with-step-types)
- [Add a step type](#add-a-step-type)
- [Integrate a provider without writing code](#integrate-a-provider-without-writing-code)
- [Add a connector adapter](#add-a-connector-adapter)
  - [Add a KYC provider](#add-a-kyc-provider)
- [Add an OTP provider](#add-an-otp-provider)
- [Add a connector error handler](#add-a-connector-error-handler)
- [Add a field type or text format](#add-a-field-type-or-text-format)
- [Add an email template](#add-an-email-template)
- [Add a better-auth social provider](#add-a-better-auth-social-provider)
- [Add a package](#add-a-package)

## Definition scopes: built-in, fixtures, users

Both `workflows/` and `email-templates/` are split into three scopes:

```
workflows/                       email-templates/
├── built-in/   shipped with the application, not configurable
├── fixtures/   flows the e2e suites run against (workflows only: skipped when NODE_ENV=production)
└── users/      yours — relocatable with WORKFLOWS_USERS_DIR / EMAIL_TEMPLATES_USERS_DIR
```

`built-in/` and `fixtures/` resolve relative to the repository root and cannot be moved. Only
`users/` can, which is what lets a deployment mount its own definitions without forking the
repository. Under Docker Compose the first two ship inside the engine image and the host `users/`
directories are mounted read-only:

```bash
WORKFLOWS_USERS_DIR=/absolute/path/to/my-workflows docker compose up
```

Only `.json` files directly inside a workflow scope are discovered — there is no recursion into
subdirectories, and no other file format is loaded.

A workflow family — every revision sharing one `id` — belongs to exactly one scope, the one whose
file created it. A file in another scope directory that reuses the `id`, at any version, fails the
boot with `WorkflowScopeConflictError`, which names both scopes and the offending file. A built-in
flow is therefore never patched from `users/`: to adapt it, fork it — copy the document under an id
of your own and rename its connector `sourceKey`s, as
`workflows/users/eu-b2c-individual-kyc-eea-local.workflow.json` does — and point your clients at the
new `workflowId`.

## Add a workflow

Drop a `.json` file into `workflows/users/` and restart the engine. It validates the file, stores it
and serves it.

To author a flow without a file, create a draft in the admin panel or through
`POST /v1/admin/workflows`. A draft is stored in the database in `users` scope, is edited with
`PUT` and removed with `DELETE` on `/v1/admin/workflows/{workflowId}/versions/{version}`, and never
runs. If a `users/` file later declares the same `id` and `version` as a stored draft, the engine
skips the file, logs the skip at error level and leaves the draft unchanged.

Check the file before restarting anything — `pnpm workflow:validate` runs the engine's own schema
validation over every scope directory, or over the paths you name, without starting the stack. It
reads `WORKFLOWS_USERS_DIR` from `.env` for the user scope, so a bare run checks the directory the
engine will actually load:

```bash
pnpm workflow:validate workflows/users/my-flow.workflow.json
```

It reports the same reason code a failed startup would. What it cannot check is the engine's own
layer — that a connector `id` names a registered adapter, that its `type` agrees with that adapter,
and whatever the adapter's `validateDeclaration` asserts — so a clean run still has to be followed
by a booting engine.

A file is a list of typed steps — see the next section for the vocabulary — and the
quickest start is to copy the closest workflow from [workflows/fixtures/](../workflows/fixtures/),
which holds the flows the e2e suites run against, each written as `custom` steps, one hand-written
compiled step each (a new fixture is written in specialized step types): `base`, `conditional-fields-and-transitions`, `file-upload`, `manual-review`,
`otp-sms`, `otp-email-typed`, `sendgrid-email` and `scoring` — `otp-sms` is the one to copy for a code
sent to a phone, `otp-email-typed` for a code sent by email, and `scoring` for named scores and
score-conditioned transitions. `send-customer-data-drop` and `send-customer-data-default`, written
in specialized step types, send customer data and drop or keep the local record (Story 3.3). The production reference
flow is [`eu-b2c-individual-kyc-eea`](../workflows/built-in/), shipped built-in in both forms —
revision 1 as `custom` steps, revision 2 (`-v2`) through the specialized types: EU B2C individual
KYC across all 30 EEA states, where the applicant chooses between a passport and a national ID card.
`eu-b2c-individual-kyc-eea-veriff` is the same flow, in the same two forms, with the KYC step bound to
`veriff_kyc`; it differs from the Sumsub family only in that binding.

**A document written as untyped steps no longer loads.** A step without a `type` — the compiled
shape, which every workflow was once written in — is refused with `INVALID_SHAPE` at that step. Run
`pnpm workflow:compile old.workflow.json --from-untyped` and save what it prints: the same steps,
each wrapped in a `custom` step, which compiles back to exactly the document you had. Everything
below about steps — statuses, transitions, refusal reasons, scoring, fallback chains — is stated
over the compiled steps a document compiles to, so it applies verbatim to what a `custom` or a
`connector-call` step declares and to what every other step type produces.

A step that parks on an `async: true` connector must declare **every** field that connector's
callback can submit: the engine re-submits the callback body through the parked step, and an
undeclared key is an `UNKNOWN` field error that loses the verdict. For a KYC connector that is
`kycOutcome`, `kycRetryStep`, `kycReasonCodes`, `kycCustomerMessage` and `kycAttemptCount` — the
last written only for a provider that does not count attempts itself (`veriff_kyc`), which is why the
Sumsub revision 1 files, written before it existed, declare four. A `kyc-identity-verification` step
declares all five. Since field names are unique across a whole document, only one step per document
can declare them — a workflow may therefore contain at most one KYC-parked step. Declaring them does
not open them to the client: a submit on the public route that carries a key any async connector of
the step lists in `callbackFields` is refused as `{field: ['CALLBACK_ONLY']}`, so an applicant can
neither write a verdict nor reset `kycAttemptCount`; only the callback and the operator reconcile
carry them through.

Because of that, anything that varies per applicant must vary inside one connector declaration. A
KYC document mapping may set `countryField` instead of `country`, naming a payload key that
carries the applicant's own ISO alpha-2 issuing country, so one declaration serves every
jurisdiction — that is how `eu-b2c-individual-kyc-eea` covers all 30 EEA states in a single file. A `countryField`, like a `payloadField`, must name a key one of the declaration's mappings carries
— required or optional — checked at startup by the adapter's `validateDeclaration` hook. `idDocType` has no
equivalent and stays fixed, so one `documents[]` entry still serves one document type.

To offer a **choice** of document in one workflow, declare one `documents[]` entry per type, mark
each `optional: true`, and name their payload keys in `optionalFieldMapping` rather than
`fieldMapping`:

```json
"fieldMapping": { "selfieDocumentId": "selfieDocument" },
"optionalFieldMapping": {
  "passportDocumentId": "passportDocument",
  "idCardFrontId": "idCardFront",
  "idCardBackId": "idCardBack"
}
```

An absent optional source is omitted from the payload instead of failing the step, and an optional
`documents[]` entry whose payload key never arrived is skipped. Optional mappings are also exempt
from the rule that a source must live in a step which always runs before the connector's — a source
written on one branch and absent on the other is exactly what they declare. That exemption is what
lets the capture steps sit on separate branches of a conditional transition, so an applicant walks
only the ones their own document needs. The source must still persist: an unpersisted cross-step
source is absent on every path, an authoring error rather than optionality.

`eu-b2c-individual-kyc-eea` is the worked example — `select_document_type` collects `documentType`,
its two `success` arms each carry a `when`, and they route to `capture_passport` or to
`capture_id_card_front`. Revision 2 says the same through `document-choice`, which exposes one port
per document (`PASSPORT`, `ID_CARD`) in place of the `when` arms, and `kyc-identity-verification`
derives the `documents[]` table and its optional mappings from the `document-capture` step on each
branch.

A workflow declares an `id`, a `version`, an optional `name`, an optional `initial` step and a list
of steps. There is no type at the workflow root — a workflow is classified by the connectors it
calls, and some call none. `id` is the identifier: what `workflowId` names throughout the HTTP
contract and what the engine stores as `workflows.key`. `name` is a display label, not an
identifier — the engine keeps one per workflow, on the `workflows` row, taken from the highest
version it has stored that declares one, so a revision that renames the flow renames it and a
revision without a `name` leaves the label alone. `GET /v1/admin/workflows/:workflowId` reports it
as `name`, null when no version declares one.
Each step names the data it collects, the connectors it calls in order, and a transition per
outcome. A connector declaration names the adapter by `id` and repeats what that adapter does as
`type`, one of `kyc`, `kyb`, `aml`, `credit`, `otp_verification`,
`email_delivery`, `sms_delivery`, `bank_verification`, `payment`, `e_signature`,
`document_storage` and `custom`; declaring a `type` that
disagrees with the adapter fails at startup. The
statuses a step may carry are `awaiting_user`, `awaiting_manual_review`, `approved`, `rejected` and
`invalid`; transitions are keyed by `success`, `rejected`, `manual.approve`, `manual.reject` and
`manual.invalid`.

Within one status group a conditional arm may be followed by **at most one** unconditional arm, which
must come last, and a status may not be declared twice unconditionally. The unconditional arm is
optional: when the conditions are exhaustive — a closed enum, say — name them all and omit it, rather
than letting an "everything else" arm silently absorb a value added to the enum later. The cost is
that a submit matching no arm ends the onboarding `invalid`.

A `rejected` transition may add `reason` — any of `ATTEMPTS_EXHAUSTED`, `CHALLENGE_EXPIRED`,
`CHALLENGE_NOT_FOUND`, `CONNECTOR_REJECTED` — to claim only those refusals, and such an arm may
target any step. Use it to recover from a refusal that is not really about the customer, such as a
one-time code that expired before it was typed:

```json
{ "status": "rejected", "reason": ["CHALLENGE_EXPIRED"], "target": "resend_phone_code" },
{ "status": "rejected", "target": "rejected" }
```

An arm without `reason` is still required and must still end on a terminal `rejected` step, so a
genuine refusal is never routed back into the flow by accident. Written as `custom` steps, the
built-in `eu-b2c-individual-kyc-eea` carries those arms by hand on `verify_phone_code`. Through the
specialized `otp-verify` type they are generated: the type emits the re-send step itself and routes
`CHALLENGE_EXPIRED` and `CHALLENGE_NOT_FOUND` to it, so revision 2 wires only `verified` and
`refused`.

A workflow may also declare named numeric scores — `scoring: { <name>: { min, max } }` at the root,
integer bounds, `min < max` — and adjust them from a step's own `scoring: [{ score, when?, add }]`
rules. Every matching rule's `add` is summed and clamped to `[min, max]` once per step, so
declaration order never changes the result, and an onboarding starts each score at its `min`. A
transition's `when` may then route on the result with `{ score, gte | gt | lte | lt }`, nested
inside `all` / `any` / `not` like any other condition — but a field's `when` and a scoring rule's
own `when` may not name a score, since the score leaf only resolves server-side and `/state`
publishes a field's `when` to the client as-is. `workflows/fixtures/scoring.workflow.json` is the
worked example, as `custom` steps.

A transition's `when` may also read the customer's stored essentials with a `customer` leaf:
`{ "customer": "documentExpiry", "isSet": true }`, `{ "customer": "documentValidDays", "gte": 30 }`
(`gte`, `gt`, `lte` or `lt`, an integer number of whole UTC days until expiry; a termless
document passes a lower bound and fails an upper one) and `{ "customer": "agreementAccepted",
"key": "<agreement key>" }`. Like the score leaf it is refused in a field's or a scoring rule's
`when`, and a `manual.*` transition reads the same essentials.
[`customer-essentials-followup.workflow.json`](../workflows/fixtures/customer-essentials-followup.workflow.json)
is the worked example; `customer-essentials.workflow.json` beside it stores the expiry.

A connector declaration may also name `errorHandler` — the `id` of a registered
`ConnectorErrorHandler`, defaulting to `fallback_on_error` when omitted — and `fallback`, an
ordered array of up to three further declarations of the same `type` but different `id`s, tried in
turn as each provider before them runs out of attempts. A fallback's `fieldMapping` and
`optionalFieldMapping` each inherit the primary's when it declares none, and a declared one
replaces the inherited map rather than merging into it; its `config` never inherits and defaults to
`{}`. `order`,
`async`, `canReject` and `errorHandler` are not repeated on a fallback — one failure policy governs
the whole slot, the whole chain included.

`retry` is the one policy a chain entry decides for itself: `{"maxAttempts": 1..5, "delayMs":
0..5000}`, defaulting to `{"maxAttempts": 2, "delayMs": 0}` on the primary and, on an entry,
overriding the primary's resolved policy field-wise — an entry naming only `maxAttempts` keeps the
slot's interval. The executor waits `delayMs` between two attempts at the same connector and
refuses to spend more than 20 seconds waiting per slot, whatever the document declares. See
[Add a connector error handler](#add-a-connector-error-handler) below for the four actions a
handler may return.

**Files are only the definition source.** At startup the engine upserts every discovered workflow's
identity into `workflows` — one row per `id`, holding its scope and the uuid `workflows.key` resolves to — and
stores each revision it has not seen before into `workflow_versions` beneath it, keyed
`UNIQUE (workflow_id, version)`. **A stored revision is immutable.** A file identical to the row
stored under its `id` and `version` is left alone, so a restart changes nothing; a file whose
definition differs from that row fails startup with `WorkflowVersionConflictError`, naming
the id, the version and the file. Publish the change as a new version instead — or, on a
development stack whose stored workflows are disposable, throw the rows away with
`pnpm stack:reset`. Everything is then served from those two tables, so a workflow can also live
only in the database. Startup fails when a file is malformed or schema-invalid, when two files
declare the same `id` **and** `version`, when a file disagrees with the revision already stored
under them, or when a file's `id` belongs to a family loaded from or stored under another scope
(`WorkflowScopeConflictError`, see [Definition scopes](#definition-scopes-built-in-fixtures-users)).

**A file that collides with a draft is skipped.** A stored `draft` is the one mutable revision, so a
file declaring its `id` and `version` is neither inserted nor compared, and startup does not fail.
The file stays unpublished until the draft is deleted or renumbered. A file colliding with a
`published` or `retired` revision behaves as described above.

**Publish a change as a new revision:** add a file with the same `id` and a higher `version` rather
than editing a stored one. Starting an onboarding without naming a version picks the highest
**published** revision — a revision in `draft` or `retired` status is skipped even when its number is
higher — and pins the onboarding to it for its whole lifetime, so nothing in flight changes shape
under a customer.

**Publish a draft from the panel.** An operator can also publish a stored `draft` from its editor
in the admin panel, or with `POST /v1/admin/workflows/{workflowId}/versions/{version}/publish`. The
engine compiles the stored document first, and refuses a draft that does not compile or whose
version is not above every published one of the family (`409 WORKFLOW_VERSION_NOT_LATEST`), and
one whose `id` and `version` a workflow file also declares (`409 WORKFLOW_VERSION_EXISTS`). A
published version is immutable, is served to unpinned starts at once, and leaves other versions'
status unchanged.

Field types, the `persist` flag, `connectorData` vs `acceptedData` and the available validation
formats are covered in
[step-data-validation.md](../packages/engine/docs/step-data-validation.md).

## Collect acceptance of an agreement

Terms, a privacy notice or anything else a customer has to accept is an **agreement**, not a
document — `documents` in this engine means uploaded files. An agreement family is identified by a
`key`, its versions are numbered by the engine, and a workflow never names a version.

Two things have to line up.

**1. Publish version 1 of the family** before any onboarding on the workflow starts:

```bash
curl -X POST http://localhost:3000/v1/admin/agreements \
  -H 'Content-Type: application/json' \
  -H "Cookie: $ADMIN_SESSION_COOKIE" \
  -d '{"key":"my-terms","type":"terms_and_conditions"}'
```

The route is guarded, so `$ADMIN_SESSION_COOKIE` is an operator's better-auth session cookie
(`better-auth.session_token=…`), from `POST /v1/auth/sign-in/email` and, for an operator with
TOTP, `POST /v1/auth/two-factor/verify-totp`, and the operator needs `agreement:write`; see
[Authentication](../packages/docs/docs/api/authentication.md). Locally with
`ADMIN_AUTH_ENABLED=false` the header can be dropped. The engine assigns `version: 1`, or
`MAX(version) + 1` if the family already exists. `type` belongs
to the family, so a later publish under the same `key` with a different `type` is rejected. There is
no `name` and no content: the entity records identity and version only.

**2. Declare the family at the root of the workflow**, naming the step that collects the tick and a
boolean field of that step:

```jsonc
{
  "id": "my-workflow",
  "version": 1,
  // A root member, beside `steps` — the same place the `scoring` declarations sit.
  "agreements": [{ "key": "my-terms", "step": "accept_terms", "acceptedWhen": "acceptedTerms" }],
  "steps": [
    {
      "name": "accept_terms",
      "type": "custom",
      "config": {
        "status": "awaiting_user",
        "data": {
          "acceptedTerms": {
            "type": "boolean",
            "required": true,
            "validation": { "oneOf": [true] },
          },
        },
        "transitions": [{ "status": "success", "target": "approved" }],
      },
    },
  ],
}
```

`step` must name a step of the workflow — any step type will do, not just `custom` — and
`acceptedWhen` a field declared in **that** step whose type is `boolean` and which is not
`persist: false`; the submit path reads the marker back out of the stored context, so any of those
being wrong is a startup failure. Keys match `^[a-z0-9][a-z0-9-]*$` and each family is declared
once; one step may collect several families.

Starting an onboarding then writes a `pending` link per declared family at the family's latest
version, and submitting the step with the field `true` accepts that linked version. A version
published between the start and the submit is not accepted: the onboarding then reads `outdated`,
and a consent-only workflow catches the customer up. Forgetting step 1 is
the common mistake: a declared family with nothing published fails every start on that workflow with
`503 AGREEMENT_NOT_PUBLISHED`. Publishing a draft that declares a family with nothing published is refused
with `409` and the same code and missing `key`, and the engine logs a warning at boot for each such key of a
published workflow; publish the agreement, then the workflow.

Publishing a later version touches no onboarding: it creates no link and sends no webhook
([0064](decisions/0064-agreement-publish-triggers-nothing.md)). To see which versions a customer
accepted, read `GET /v1/admin/customers/:id/agreements`. Do not drive re-consent from
`GET /v1/onboardings?agreementStatus=outdated`: the status is per onboarding, and an acceptance in a
new onboarding leaves the old one `outdated`, so that list never empties. To ask a customer again,
start a consent-only workflow for them: a
`"customer": { "mode": "requires-existing" }` root and one step bound to the family (the docs guide
`collecting-new-consents` has the document). There is no route that links or accepts a version
outside a workflow step.
Pass `expectedVersion` on the publish to fail with `409 AGREEMENT_VERSION_MISMATCH` instead of cutting a version you did not expect. Working
examples: `base-terms` on `accept_terms` in [`workflows/fixtures/base.workflow.json`](../workflows/fixtures/base.workflow.json),
and `eu-b2c-terms` plus `eu-b2c-privacy-notice` on `collect_contact` in
[`eu-b2c-individual-kyc-eea`](../workflows/built-in/). The root is the only place the array is
accepted, whatever the steps are written as: both revisions of `eu-b2c-individual-kyc-eea` declare
the same family identically — revision 1 as `custom` steps, revision 2 as specialized ones whose `consents` member generates the
field `acceptedWhen` names.

**Adding a new agreement type** is one array entry. `AGREEMENT_TYPES` in
[agreement.types.ts](../packages/engine/src/agreements/agreement.types.ts) holds
`terms_and_conditions` and `privacy_notice`; the publish DTO, the admin list filter and the webhook
payload all validate against that array, and the OpenAPI document's `AgreementType` enum is spread
from it, so the only other step is `pnpm openapi:generate`. `type` is a classification for
operators and consumers — the engine's behaviour is identical for every value.

## Integrate a provider without writing code

If the provider speaks plain JSON over HTTP, use the built-in `http_request` connector and describe
the call entirely in the workflow's `config`. Placeholders come from exactly three namespaces:

| Placeholder                                                                                                            | Resolves to                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{{payload.<key>}}`                                                                                                    | a `fieldMapping` key on this connector                                                                                                                                          |
| `{{secrets.<alias>.<key>}}`                                                                                            | an entry of the `HTTP_CONNECTOR_SECRETS` env map                                                                                                                                |
| `{{execution.onboardingId}}`, `{{execution.stepName}}`, `{{execution.customerId}}`, `{{execution.customerExternalId}}` | the current execution; the two customer keys are `null` until the onboarding has a customer (a whole-value placeholder resolves to `null`, one embedded in text fails the call) |
| `{{execution.documentExpiresAt}}`, `{{execution.documentTermless}}`                                                    | the customer's stored document expiry: the `YYYY-MM-DD` date, or `null` when unknown or termless; `documentTermless` is a boolean, `false` when unknown                         |

Outcomes map by status: `2xx` accepts, `4xx` becomes retryable field errors translated back to your
workflow's field names, and `3xx`/`5xx`/network/timeout is an integration failure rather than the
customer's fault. `response.errorStatuses` exists so a `401` from a rotated credential is not blamed
on the person filling in the form.

There is deliberately **no `context` namespace**: every value sent to a third party must be declared
on the step, which is what keeps the outbound data flow auditable by reading the workflow JSON alone.
Every `{{secrets.*}}` reference is checked against `HTTP_CONNECTOR_SECRETS` when the workflow loads,
so a missing secret fails startup rather than someone's onboarding.

Unlike a dedicated adapter, this connector declares no `settingsSchema`: its aliases and keys are
named by workflow JSON rather than by the adapter, so its secrets stay deployment configuration and
it never appears on `/v1/admin/connectors`.

Full contract: [http-request-connector.md](../packages/engine/docs/http-request-connector.md).

## Author a workflow with step types

A document declares `steps`, each naming a step type, and the engine compiles them into the one
step shape it runs before validating it, so everything the previous section says still applies —
the same statuses, the same field types, the same startup checks. What the specialized types change
is how much you write: `workflows/built-in/eu-b2c-individual-kyc-eea-v2.workflow.json` is the same
flow as revision 1 in 271 lines rather than the 957 revision 1 needs as `custom` steps, and a spec
pins the two to each other step by step — identical, except that revision 2 sends the one-time code
from a step of its own.

A step names a type, its config, the fragments merged into it, and a target step per output port:

```jsonc
{
  "name": "collect_personal",
  "type": "identity-profile",
  "config": { "nationalities": "eea", "minAgeYears": 18, "maxAgeYears": 120 },
  "include": [
    { "type": "address", "config": { "countries": "eea" } },
    {
      "type": "form",
      "config": { "fields": { "actingForSelf": { "type": "boolean", "required": true } } },
    },
  ],
  "edges": { "success": "collect_purpose" }, // port → step
}
```

Most steps compile to exactly one runtime step of the same name; a few types — `otp-verify`, a
two-sided `document-capture` — compile to several, named `<step>_<key>`. Six rules are worth
knowing before you start:

**A step type can publish a root declaration.** `publish` returns it, and the compiler assembles every
step's before any `compile` runs. `create-customer` publishes the root `customer`; `send-customer-data`
publishes its optional `localRecord` as a root `localRecords` entry naming the compiled step, which
the engine reads with `Workflow.findStepLocalRecord` and freezes at send (decision record
[0069](decisions/0069-local-record-per-send-step.md)).

**An edge names a step, not a compiled step.** The compiler resolves it to that step's entry step,
so you never have to know that `capture_id_card` starts at `capture_id_card_front`. Every
non-optional port must be wired; an unwired one fails the document at load rather than compiling a
step that goes nowhere.

**`include` merges fields into one screen.** Only a composable type may appear there — `form`,
`contact-details`, `consents`, `identity-profile`, `address`, `questionnaire`. The step type's own
fields come first, then each fragment in declared order, and that is the order the client renders.
Use `{"type": "form", "config": {"fields": {…}}}` for a field no fragment covers.

**Specialized steps find each other through canonical names.** `identity-profile` publishes
`firstName`, `lastName`, `dateOfBirth` and `nationality`; `address` publishes `street`, `town`,
`postCode` and `country`; `questionnaire` publishes each answer with the provider path it maps to;
the capture steps publish which document they collect. `kyc-identity-verification` builds its whole
connector declaration from those, which is why its config is five keys rather than 209 lines. The
corollary is that it fails at load if nothing in the document collects an attribute it needs —
that is the check working, not a bug.

**A step that calls a connector says which kind it can drive.** `otp-verify` takes an
`otp_verification` connector of its `channel` (`sms` or `email`) — `twilio_sms_otp` for `sms`,
`smtp_email_otp` for `email` — and a connector of the other channel fails at startup;
`kyc-identity-verification` takes `kyc`; `notify` takes `email_delivery` or `sms_delivery`;
`http-call` takes `custom` and defaults to `http_request`. Binding anything else fails at load with
the path of the offending `connector`, and `GET /v1/admin/step-types` lists each type's
`connectorTypes` so a builder can offer only connectors that fit. Where the type derives the
connector's payload, you may add to it but not override it: `otp-verify` accepts extra
`fieldMapping` keys beside `recipient` and `code`, and `kyc-identity-verification` accepts extra
`fieldMapping` and `config` keys beside what it builds from the contract.

Collecting a contact address and proving it are two steps. `contact-details` collects `email` and
`phoneNumber` — each `required`, `optional` or `omitted` — under the names `otp-verify` looks for,
so the verification step needs no field configuration of its own:

```jsonc
{
  "name": "collect_contact",
  "type": "contact-details",
  "config": { "email": "required", "phoneNumber": "required" },
  "include": [{ "type": "consents", "config": { "consents": [{ "key": "terms" }] } }],
  "edges": { "success": "send_phone_code" },
},
{
  "name": "send_phone_code",
  "type": "otp-verify",
  "substeps": { "verify": "verify_phone_code", "resend": "resend_phone_code" },
  "config": { "channel": "sms", "connector": { "id": "twilio_sms_otp" } },
  "edges": { "verified": "collect_personal", "refused": "rejected" },
}
```

`otp-verify` sends to whatever the channel's canonical field resolves to — `phoneNumber` for `sms`,
`email` for `email` — and fails at load if no earlier step publishes it; set
`recipientField` when the number lives under another name. Its second compiled step collects the
code and never persists it.

**Rename a generated step when a client depends on the old name.** Compiled step names are
client-visible. `otp-verify` named `send_phone_code` generates `send_phone_code_verify`;
`"substeps": {"verify": "verify_phone_code"}` keeps the name a caller already knows. That is how
revision 2 of the built-in workflow keeps revision 1's step names.

**Any step may score.** `"scoring": [{ "score", "when"?, "add" }]` on a step attaches the rules to
the compiled step whose submit decides the step's outcome — the entry step, or the check for
`otp-verify` — and a conditional edge may then route on the result with a score leaf, so a risk
band needs no `risk-score` step of its own. `terminal` and `risk-score` refuse the list.

**Any arm may opt out of the client notification.** `{ "target": "…", "webhook": { "notify": false } }`
on an edge arm is the compiled form's per-transition opt-out, reachable from every port.

**A connector binding carries its failure policy.** Beside `id`, `name`, `type` and the additions
the slot allows, a `connector` block may name `errorHandler`, `retry` and up to three `fallback`
entries — each an `id` of the same capability, with its own `retry` and, where the slot allows,
`fieldMapping` and `config` additions laid under the keys the type derives (an entry declaring none
inherits the primary's). An `otp-verify` fallback is another `otp_verification` provider of the same
channel: the type derives the same `config: { operation, channel }` onto every entry, and the check
accepts a code whichever provider in the chain delivered it.
`packages/engine/test/connector-fallback-chain.e2e-spec.ts` writes and runs a worked example.

Reach for `connector-call` when the connector you need has no specialized type — a mock adapter in
a fixture, a provider integrated by declaration alone. It collects `fields` (and takes `include`
and `canonical` like `form`) and declares `connectors` exactly as a compiled step does, in full; it
exposes `success`, and `rejected` whenever one of them declares `canReject`. `manual-review`'s
`invalid` port is optional for the same reason: a hand-written review need not offer it.

Reach for `custom` when nothing else can say what you need. It carries a hand-written compiled step
verbatim — status, data, connectors, scoring and raw transitions — so typed steps are never less
expressive than the compiled form they compile to, and a document written as untyped steps converts
to a list of these one step at a time. Its transitions name compiled step names rather than ports,
so it is opaque to a builder, and its config is validated against the compiled schema's own
definitions, so a mistake is reported at `steps[i].config.…`.

`decision`, `risk-score`, `create-customer` and `create-business` collect nothing, and the engine advances an onboarding only on a
submit, so each costs the customer an extra empty `POST /submit`. Prefer a specialized step's own
ports where you can — `document-choice` routes on the same submit that collects the choice — or a
**conditional edge**, which forks any port without a step of its own:

```jsonc
"edges": {
  "success": [
    { "when": { "field": "country", "equals": "FR" }, "target": "domestic_check" },
    { "target": "international_check" }, // the fallback, which must come last
  ],
}
```

**`meta`.** A free-form object on the root and on any step, ignored by the compiler and kept in the
stored document — where a builder keeps titles, descriptions and canvas positions.

**When something is wrong, the error says where.** `WorkflowInvalidError.path` names the step, the
edge or the config member at fault — `steps[3].edges.PASSPORT`, `steps[0].config.connectors[0]` —
and `pnpm workflow:compile <file>` prints it. `POST /v1/admin/workflows/compile` runs the same
checks, plus every adapter's own and source-key uniqueness against the stored `published` and
`retired` revisions (stored drafts are skipped), and returns the compiled steps and each step's ports
without storing anything; `GET /v1/admin/step-types` and
`GET /v1/admin/step-types/schema` serve the palette and the schema a builder needs.

The full type list, their ports and the presets they carry are in
[IMPLEMENTATION.md §2.1](./IMPLEMENTATION.md#21-step-types-the-authored-form).

## Add a step type

One module implementing `WorkflowStepTypeDefinition` plus one entry in
`packages/shared/ddl-schema/src/step-types/step-type.registry.ts`. There is no schema file to edit —
the workflow JSON Schema is derived from the registry in memory and keyed to its version, exactly as
the compiled schema is derived from the field-type registry.

```ts
type WaitingRoomConfig = { readonly note: string };

export const waitingRoomStepTypeDefinition = {
  type: 'waiting-room',
  category: 'collect',
  buildConfigSchema: () => ({
    type: 'object',
    additionalProperties: false,
    required: ['note'],
    properties: { note: { type: 'string', minLength: 1 } },
  }),
  parseConfig: (config, fail) =>
    typeof config?.note === 'string' ? { note: config.note } : fail('INVALID_VALUE'),
  listPorts: () => [{ name: 'success' }],
  listSubStepKeys: () => [null],
  buildFields: () => ({ waitingRoomNote: { type: 'text', required: true } }),
  compile: (context) => [
    {
      name: context.stepNames[0],
      status: 'awaiting_user',
      data: context.fields,
      transitions: [{ status: 'success', target: context.targets.success }],
    },
  ],
} as const satisfies WorkflowStepTypeDefinition<WaitingRoomConfig>;
```

What each member owes the compiler:

- **`buildConfigSchema`** is composed into the workflow schema behind an `if type is X` arm, and is
  what a builder renders a config form from. Use `additionalProperties: false` so a typo fails at
  load naming the property.
- **`parseConfig`** is the authority; the schema is the diagnostic. Validate anything the schema
  cannot express here, and resolve every default so `compile` reads a complete config.
- **`listSubStepKeys`** returns `null` for the step's own name and a key for each generated
  sub-step; `[0]` is the entry step every inbound edge resolves to. Return as many keys as
  `compile` returns steps — a mismatch fails the document.
- **`buildFields`** contributes to the step's _entry_ step only. A later sub-step's fields are
  created in `compile`.
- **`resolveScoringStepKey`** is optional and names the sub-step a step's own `scoring` attaches
  to; left out, the entry step. Return `undefined` from a type with nothing to score on, and a step
  of it declaring `scoring` fails at `steps[i].scoring`.
- **A type that calls a connector** declares a `connectorSlot`, reads the binding with
  `readConnectorBinding`, lays the author's additions under what it derives with
  `mergeDerivedWithExtras`, and spreads `buildFailurePolicy(binding, deriveEntry)` onto the
  declaration it emits, so `errorHandler`, `retry` and the fallback chain reach every provider in
  the slot. `notify.step-type.ts` is the shortest worked example.
- **`context.targets[port]`** is opaque. Write it as a transition's `target` and nothing more; the
  compiler substitutes the destination — or fans the transition out into one arm per condition,
  for a conditional edge — after you return. Writing a target for a port you were not given, or
  ignoring one that was wired, fails the document as a type defect.
- **`publish`** is optional, and is how a downstream step finds what you collect. Claim a canonical
  role only when your field genuinely means that attribute — two steps claiming one role fails the
  document.
- **`compile`** receives the merged fields, the resolved target step per port, and the assembled
  document contract. Emit ordinary compiled steps; nothing downstream knows a step type produced
  them.

Mark a type `composable` only if it compiles to exactly one step with no connectors and no ports
beyond `success` — `step-type.registry.spec.ts` asserts that for every composable type, because a
fragment's control flow would be silently discarded when it is merged.

Mount a type from outside the package with `registerStepType(definition)` during startup, before
the first workflow is validated. `step-type.registry.spec.ts` proves that path end to end,
including that the schema rebuilds around the new type.

## Add a connector adapter

When a provider needs real code — an SDK, a signature scheme, a non-JSON payload — implement the one
`ConnectorAdapter` interface in
[connector-adapter.port.ts](../packages/engine/src/connectors/ports/connector-adapter.port.ts).
An adapter declares an `id` — its own unique identifier, `smtp` — and a `type`, what it
does, from `CONNECTOR_TYPES`: `kyc`, `kyb`, `aml`, `credit`, `otp_verification`,
`email_delivery`, `sms_delivery`, `bank_verification`, `payment`, `e_signature`,
`document_storage`, `customer_data_delivery` and `custom`.
Two providers of the same capability share a value, so `sendgrid_email` and `smtp` are both
`email_delivery`, and `custom` covers a connector with no capability of its own. The capability
groups connectors for an operator; it never changes how one is invoked. `execute` receives the declaration,
the execution identifiers, the onboarding context and the mapped payload, and returns one of
`accepted`, `rejected`, `invalidData`, `pending` or `invalid`.

An adapter that needs credentials declares a `settingsSchema` — the keys it accepts, which are
secret, which are required, and an optional `pattern` a submitted value must match — and reads
them through `ConnectorSettingsService.resolve(this)`
rather than `ConfigService` directly. That is what puts the adapter on `/v1/admin/connectors`,
letting an operator supply and rotate its credentials at runtime. The database is the only
source: there is no environment fallback, so a key absent from `connectors` is
unconfigured and raises `503 CONNECTOR_NOT_CONFIGURED` at execution time. An adapter with no
`settingsSchema` is not configurable and does not appear on the admin API.

1. **Put the class under `packages/engine/src/connectors/adapters/users/`.** The built-in and
   fixture adapters live in sibling directories; keeping yours separate makes a fork easy to rebase.
2. **Register it** in `USER_CONNECTOR_ADAPTER_PROVIDERS` in
   [connectors.module.ts](../packages/engine/src/connectors/connectors.module.ts) — the slot exists
   for exactly this. Startup asserts that every connector `id` is unique across all adapters. That
   registration is also what makes `GET /v1/admin/connectors` report the adapter's `scope` as
   `users` — the same `built-in` / `fixtures` / `users` vocabulary as workflow and email-template
   scopes, derived from which provider array the adapter sits in, not from anything you declare on
   the class.
3. **Implement `validateDeclaration`** if your adapter requires particular `config`, so a bad
   workflow fails at boot instead of on someone's onboarding.
4. **For a provider that answers later**, set `supportsAsyncCallback` and declare `callbackAuth` —
   startup refuses one without the other. An HMAC recipe reads its secret from the setting named by
   `callbackAuth.secretSettingKey`, `callbackSigningSecret` by default — set it when your provider
   signs both directions with the one secret it already issued you (`veriff_kyc` names
   `sharedSecretKey`), so no second secret has to be stored. Return `accepted` from `execute` and declare `async: true`
   on the workflow step; the engine — not the adapter — parks the step, and the provider then calls
   `POST /v1/webhooks/<your id>/callback` and the engine resumes the connector chain from that
   connector's order, skipping everything already done. See
   [connector-callback-signatures.md](../packages/engine/docs/connector-callback-signatures.md) and
   the reference implementation in
   [mock-async-callback.connector.ts](../packages/engine/src/connectors/adapters/fixtures/mock-async-callback.connector.ts).

   [sumsub-kyc.connector.ts](../packages/engine/src/connectors/adapters/built-in/sumsub-kyc.connector.ts)
   is the richest example shipped: async with a real `callbackAuth` recipe, a `settingsSchema`
   carrying a secret field, a per-declaration `config` it parses itself, documents resolved through
   `CompletedOnboardingDocumentResolver` and `ObjectStoragePort`, and a `mapCallbackResult` that maps
   a provider verdict to a domain outcome carried in `submittedData` rather than to an engine
   transition — see [decision 0005](decisions/0005-kyc-connector-outcome-contract.md) for why. It is
   a thin subclass of the shared KYC kernel; **if your provider does identity verification, do not
   write an adapter from scratch — [add a KYC provider](#add-a-kyc-provider) below.**

5. **Make it selectable (optional, nothing to register).** An operator can switch a workflow step's
   connector on one published version or on all of them from the workflow details page
   ([decision 0038](decisions/0038-runtime-connector-selection.md)). One set of rules
   (`ConnectorSelectionRules`, `packages/engine/src/workflows/domain/connector-selection.ts`) decides
   both what the page offers for a step and what a save accepts, so your adapter is offered exactly
   when it would be accepted: its `type` equals the declaration's, it supports a callback for an
   `async: true` slot, the step declares every one of its `callbackFields`, and its
   `validateDeclaration` accepts the step. Two things are yours to get right. Declare
   `callbackFields` on an async adapter: every `submittedData` key its callback can emit, which a
   step bound to the adapter must declare in `data`, or the engine refuses the choice
   (`callback_fields_missing`) and refuses to boot a step already bound to it. And let
   `validateDeclaration` decide whether the adapter accepts a step authored for another provider: a
   selection runs it with the primary's `id` replaced and the authored `config` and field mapping
   kept, a throw is refused as `declaration_invalid`, and the page simply leaves such an adapter
   out. A flow meant to switch between two providers therefore authors the keys both need — the
   shipped Veriff family carries Sumsub's `levelName` and `questionnaireDefinitionId` for that
   reason. The page lists adapters in the `fixtures` scope only outside production.

A `customer_data_delivery` adapter (the capability of the `send-customer-data` step) has one extra
duty: it answers `ConnectorExecutionResult.accepted()` when the destination acknowledged the data, or
throws `CustomerDataDeliveryFailedException` (`ports/customer-data-delivery.ts`) when it did not,
with a `reason` of `timeout`, `network`, `status` or `signing`. It returns neither `rejected` nor `invalidData`.
The engine records an acknowledged delivery and audits a failed one by the connector type, so the
adapter writes neither. [http-customer-data.connector.ts](../packages/engine/src/connectors/adapters/built-in/http-customer-data.connector.ts)
is the reference; [object-storage-customer-data.connector.ts](../packages/engine/src/connectors/adapters/built-in/object-storage-customer-data.connector.ts)
is a second, which writes a file through `ObjectStoragePort.writeObject` and reads its `format` from the binding's `config`; [conductor-customer-data.connector.ts](../packages/engine/src/connectors/adapters/built-in/conductor-customer-data.connector.ts)
is a third, which writes nothing itself and returns the mapped payload as `keptCustomerData`, for the engine to merge into the customer's kept data in the submit transaction.

Workflows then reach your adapter by its `id`, which a step's connector declaration names directly
(`{"name": "...", "id": "smtp", "type": "email_delivery"}`). `fieldMapping` and
`optionalFieldMapping` are the two channels from onboarding data into it. What they may name is
settled at load time: a source field must be written in the same step, or in a step every path
passes through — except for an optional mapping, which is exempt from that second half precisely
because it declares a source that may be absent. Nothing else in the engine changes.

Adapters shipped today: `http_request`, `http_customer_data`, `object_storage_customer_data`, `conductor_customer_data`, `sendgrid_email`, `smtp`, `smtp_email_otp`, `sumsub_kyc`,
`twilio_sms_otp`, `veriff_kyc`, and the `mock_*` fixtures used by the example workflows. A one-time-code provider
extends a base class instead of implementing the port: see
[Add an OTP provider](#add-an-otp-provider).

### Add a KYC provider

`sumsub_kyc` and `veriff_kyc` share one kernel, `connectors/adapters/built-in/kyc/`
([decision 0037](decisions/0037-kyc-connector-kernel-and-providers.md)), so a third identity
provider is its wire half and a few registration lines, not a copy of the correlation and
outcome mapping. The engine-level port stays flat and keyed by `id`; the sharing is one layer down.

1. **Implement `KycProvider`** ([kyc-provider.port.ts](../packages/engine/src/connectors/adapters/built-in/kyc/kyc-provider.port.ts))
   in `<name>-kyc/<name>-kyc.provider.ts` beside the others (`built-in/` in the repository, `users/` in a fork), with its HTTP client beside it
   ([veriff-client.ts](../packages/engine/src/connectors/adapters/built-in/veriff-kyc/veriff-client.ts)
   is the shorter example: plain `fetch` under `AbortSignal.timeout`, one method per endpoint,
   every failure a feature-local `<NAME>_UNAVAILABLE` exception, and a warn line naming the HTTP
   status or the error class before it). A provider also owns whatever its media limits need — the
   kernel hands over the stored bytes unchanged, and `veriff-kyc/veriff-media-fitter.ts` is the
   example of a provider downscaling them itself. The provider declares:
   - `id` and `name`, and a `settingsSchema` — which is all it takes for the admin panel's
     Connectors page to show a card for it;
   - `callbackAuth`, the HMAC recipe for the provider's webhook, with `secretSettingKey` if one
     secret signs both directions;
   - `countsAttempts`: `true` only if the provider reports an attempt count on its verdict; `false`
     makes the kernel count resubmissions in `kycAttemptCount`;
   - `validateConfig(providerConfig, config)`, the startup check of the keys no kernel rule consumed
     — `config` is the whole parsed declaration, for a rule that depends on the document list;
   - `submit(settings, submission) → {providerReference}` — the applicant, the already-read
     documents (countries as alpha-2, each naming the step field it was uploaded under) and any
     questionnaire arrive built. Throw `KycDocumentUnsupportedError` before the first provider call
     for a document the provider cannot take — `veriff_kyc` does for anything but an image, since
     Veriff accepts PDFs only per account — and the kernel answers it as a retryable
     `UNSUPPORTED_CONTENT_TYPE` error on that field, so the applicant uploads again.
     `submission.customerId` is the onboarding's customer, or `null`: send it as the person's
     identity at the provider when set, so one customer is one applicant there, and send what you
     sent before when `null`. The kernel has already refused a submit while another onboarding of
     the customer waits on the connector or is in a retry, so `submit` never sees two open
     verifications of one customer. A provider that reuses an applicant may also throw, before any
     upload, `KycApplicantLevelMismatchError(providerId, applicantLevel, levelName)` (the applicant
     is on another level and the workflow did not ask to move it) or
     `KycApplicantFinallyRejectedError(providerId)` (the provider rejected the person for good).
     The kernel answers them as retryable `KYC_APPLICANT_LEVEL_MISMATCH` and
     `KYC_APPLICANT_FINALLY_REJECTED` errors on the first document field and never retries or
     falls back, as for `KycDocumentUnsupportedError`; `sumsub_kyc` is the example;
   - `parseCallback(input, settings)`, reducing the webhook to `{onboardingId?, providerReference?,
actionable, hint?}`; set `actionable: false` for a webhook that decides nothing. The kernel finds
     the onboarding by `providerReference` (the park's) first, so return `onboardingId` only for what
     the provider echoes and may be an onboarding id, and omit it when it echoes a customer id you
     cannot rely on; it is the fallback, and a value that is not a UUID is acknowledged;
   - `fetchVerdict(settings, event, context) → KycVerdict`, which **reads the verdict back from the
     provider** rather than trusting the webhook body, and maps the provider's own states onto
     `pending`, `needs_review`, `approved`, `declined` or `resubmission`. A state you cannot map is
     thrown, never defaulted: the callback answers 5xx and the provider redelivers;
   - on an `approved` verdict, optionally `documentExpiry`: `{ expiresAt: 'YYYY-MM-DD' }` or
     `{ termless: true }`, read from the provider's own verified document (omit it when the provider
     reports none). The kernel keeps it only for a `verified` outcome and stores it on the
     customer when the onboarding finishes; workflows read it through the `customer` leaf
     (see [Add a workflow](#add-a-workflow));
   - optionally `onRetry(settings, event, target)`, for a provider that must reset something before
     the applicant tries again;
   - optionally `readVerificationDetail(settings, providerReference)` and
     `readVerificationImage(settings, providerReference, imageId)`, so an integrator can read the
     provider's verification detail with its API key
     ([decision 0077](decisions/0077-read-the-providers-verification-detail-on-request.md)).
     Return the `VerificationDetail` of
     [verification-detail.ts](../packages/engine/src/connectors/ports/verification-detail.ts)
     with your provider's own JSON, unmapped, in its three parts (`applicant`, `images` whose
     items carry the id the image read takes, `screeningHits`), and `undefined` from the image read when the
     provider holds no image by that id. Resolve credentials from `settings` as `submit` does, and
     fail like the rest of the client (`<NAME>_UNAVAILABLE`). Store nothing: the engine keeps only
     the `providerReference` your `submit` returned. A provider that leaves them out answers
     `404 VERIFICATION_DETAIL_NOT_FOUND`; `sumsub_kyc` is the example.
2. **Subclass `KycConnector`** in `<name>-kyc.connector.ts`: an `@Injectable()` class
   whose constructor takes the provider and the kernel's dependencies and calls `super`, exactly as
   [veriff-kyc.connector.ts](../packages/engine/src/connectors/adapters/built-in/veriff-kyc.connector.ts)
   does.
3. **Register both** in [connectors.module.ts](../packages/engine/src/connectors/connectors.module.ts):
   the connector in `BUILT_IN_CONNECTOR_ADAPTER_PROVIDERS` (or `USER_CONNECTOR_ADAPTER_PROVIDERS` for a fork's own provider), and the provider and its client in the module's
   providers. If the provider needs a base URL or timeout, add them to `AppConfig` and `.env.dist`
   beside `SUMSUB_*` / `VERIFF_*`.
4. **Add a workflow family** that binds it: a built-in family is a copy of an existing one, as
   `eu-b2c-individual-kyc-eea-veriff` is, with the connector binding changed (the `custom` form
   declares `kycAttemptCount` if your provider does not count attempts).
   `checked-in-workflows.spec.ts` runs the adapter's load-time config check over it.
5. **Let it be selected**: nothing to add. A `kyc` connector the kernel builds declares its
   `callbackFields` itself (the `kyc*` fields, plus `kycAttemptCount` when `countsAttempts` is
   `false`), so a typed KYC step can be switched to it from the workflow details page, and a
   hand-written step that lacks one of them is refused. Return `providerReference` from `submit`:
   it is recorded on the parked onboarding, and the kernel drops a callback carrying another
   reference as a superseded session.
6. **Document it**: the adapter table and the KYC section in `docs/IMPLEMENTATION.md`, the fixtures
   table, the error code in the error table if you added one, and the documentation site's
   configuration page.

What the kernel already does, and a provider must **not** repeat: parse and validate the common
`config`; resolve the document countries and read every captured document before the first provider
call; build the applicant from the eight canonical roles; resolve credentials; the UUID and
redelivery guards; the outcome rules in `kyc-outcome.ts` (including the identity guard on an
approval and the attempt cap on a resubmission); the closed `submittedData` shape; and the log lines.
A provider that re-derives any of these will drift from the other providers on what `human_review`
or `retry` means, which is the problem the kernel exists to prevent.

## Add an OTP provider

Every one-time-code connector extends the abstract `BaseOtpConnector` in
[base-otp.connector.ts](../packages/engine/src/connectors/adapters/built-in/otp/base-otp.connector.ts).
The base class owns everything that must not differ between providers: it generates the code,
stores a salted hash of it with an expiry and an attempt budget, enforces the send limit, and checks
what the customer types. A provider only **delivers** a code the engine already made, so a new
provider — another SMS gateway, a WhatsApp API, an email API — is one subclass:

```ts
@Injectable()
export class AcmeSmsOtpConnector extends BaseOtpConnector {
  readonly id = 'acme_sms_otp';
  readonly name = 'acme_sms_otp';
  readonly channel: OtpChannelName = 'sms'; // one of OTP_CHANNELS in @tsh/ddl-schema
  readonly settingsSchema: ConnectorSettingsSchema = {
    fields: [{ key: 'apiKey', secret: true, required: true }],
  };

  constructor(
    connection: OtpChallengesConnection,
    challenges: OtpChallengesRepository,
    private readonly connectorSettingsService: ConnectorSettingsService,
  ) {
    super(connection, challenges);
  }

  protected async deliver(recipient: string, code: string): Promise<OtpDeliveryOutcome> {
    const settings = await this.connectorSettingsService.resolve(this);
    // Call the provider with settings.get('apiKey'). Return OTP_DELIVERY_OUTCOMES.invalidRecipient
    // when it refuses the number itself; throw OtpDeliveryFailedException on any other failure.
    return OTP_DELIVERY_OUTCOMES.delivered;
  }
}
```

1. **Write the class** — in `adapters/users/` for your own, beside
   [twilio-sms-otp.connector.ts](../packages/engine/src/connectors/adapters/built-in/twilio-sms-otp.connector.ts)
   and
   [smtp-email-otp.connector.ts](../packages/engine/src/connectors/adapters/built-in/smtp-email-otp.connector.ts)
   for a built-in one. Pass `OtpChallengesConnection` and `OtpChallengesRepository` to `super`, and
   inject whatever `deliver` needs after them. `deliver` delivers `code` to `recipient` and returns
   `OTP_DELIVERY_OUTCOMES.delivered`, or returns `OTP_DELIVERY_OUTCOMES.invalidRecipient` when the
   provider refuses the address or number itself — the submit then fails `400` on the recipient's
   field, so the person can give another. Anything else throws: `OtpDeliveryFailedException`
   (`500 OTP_DELIVERY_FAILED`) when the transport fails or the provider answers with an error, and
   `503 CONNECTOR_NOT_CONFIGURED`, naming the key, for a setting `settings.get` cannot resolve. Only
   `delivered` stores anything, so the declaration's error handler can retry or fall back. Read the
   provider's response body to the end, so the connection returns to the pool. Do not store, log or
   return the code.
2. **Register it** like any other adapter: add the class to `USER_CONNECTOR_ADAPTER_PROVIDERS` (or
   `BUILT_IN_CONNECTOR_ADAPTER_PROVIDERS`) in
   [connectors.module.ts](../packages/engine/src/connectors/connectors.module.ts). Its
   `settingsSchema` puts it on `GET /v1/admin/connectors` and the admin panel's Connectors tab under
   its own id; a provider that delegates to another connector, as `smtp_email_otp` does to `smtp`,
   declares none.
3. **Bind it in a workflow** by id: `"connector": { "id": "acme_sms_otp" }` on an `otp-verify` step
   of the same `channel`. Switching provider later is an edit to that id; failing over is a
   `fallback` entry naming another provider of the channel, for example
   `{ "id": "acme_sms_otp", "fallback": [{ "id": "twilio_sms_otp" }] }`. A code is stored per
   onboarding and channel, not per provider, so the check finds it whichever provider sent it.

A new **channel** is a new value in `OTP_CHANNELS` in `@tsh/ddl-schema`
([otp-verify.step-type.ts](../packages/shared/ddl-schema/src/step-types/types/otp-verify.step-type.ts)),
with a canonical contact role in that file's `CHANNEL_DEFAULTS` so the step knows which collected
field to challenge, plus a provider declaring it. Rebuild the package
(`pnpm --filter @tsh/ddl-schema build`) before the engine sees the change.

The code length, lifetime, attempt budget and send limit are constants in `BaseOtpConnector` and
the same for every provider; a subclass cannot change them.

## Add a connector error handler

A connector error handler is a policy for what happens when a connector's adapter throws: retry,
fall back to a declared alternative, swallow the failure, or propagate it. It never performs that
decision itself — `handle` is synchronous and pure, and only `WorkflowConnectorExecutorService`
retries, falls back, continues or propagates.

Implement the one `ConnectorErrorHandler` interface in
[connector-error-handler.port.ts](../packages/engine/src/connectors/ports/connector-error-handler.port.ts):

```ts
export interface ConnectorErrorHandler {
  readonly id: string;
  handle(failure: ConnectorFailure): ConnectorFailureAction;
}
```

`id` is the value a connector declaration's `errorHandler` field names. `handle` receives the
declaration that failed, the thrown error, the `status` when the error was a Nest `HttpException`,
the current `attempt`, the declaration's resolved `retry` policy, and whether a further link of the
chain is available, and returns one of four actions:

| Action      | Meaning                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------- |
| `retry`     | Call the same connector again, after its `retry.delayMs`. Bounded by `retry.maxAttempts`. |
| `fallback`  | Run the next link of the declaration's `fallback` chain in its place.                     |
| `continue`  | Swallow the failure: this connector counts as accepted, the chain moves on.               |
| `propagate` | Rethrow. The step does not advance and the caller sees the provider's error.              |

A handler sees only a thrown error, never a returned `rejected`, `invalidData` or `invalid` —
those are the adapter's own answer and stay authoritative; re-asking another provider after one
already said no would let an applicant shop for a yes.

1. **Put the class under `packages/engine/src/connectors/error-handlers/users/`.** The built-in
   handlers live in a sibling directory, mirroring how adapters are split.
2. **Register it** in `USER_CONNECTOR_ERROR_HANDLER_PROVIDERS` in
   [connectors.module.ts](../packages/engine/src/connectors/connectors.module.ts) — the slot
   exists for exactly this. Startup asserts that every handler `id` is unique across all groups.
3. **Name it** in a connector declaration's `errorHandler` field. A declaration that names none
   gets `fallback_on_error`, the default.

Three handlers ship today: `fallback_on_error` (the default — falls back when one is available,
else propagates), `retry_then_fallback` (a 4xx status goes straight to fallback-or-propagate; a
5xx or statusless failure retries while the declaration's own `retry.maxAttempts` allows, then
falls back or propagates), and `continue_on_error` (always continues). Full reference:
[error-handlers/README.md](../packages/engine/src/connectors/error-handlers/README.md).

## Add a field type or text format

Field types and validation formats are two registries in `@tsh/ddl-schema` rather than a checked-in
schema — see [fields/](../packages/shared/ddl-schema/src/fields/) and
[formats/](../packages/shared/ddl-schema/src/formats/). A new one is an entry plus its guard, with no
engine change, and because the package is framework-free the admin panel and any future authoring
tool pick it up from the same contract.

What a new type or format must respect is described in
[extending-field-types.md](../packages/shared/ddl-schema/docs/extending-field-types.md).

## Add an email template

Put an HTML file in `email-templates/users/` and reference it from a connector by its scope-prefixed
path — `"templatePath": "users/welcome.html"`. Template variables are supplied through the step's
`fieldMapping`. A path that omits a known scope prefix, is absolute, or resolves outside its scope
directory is rejected and the connector step fails. `email-templates/fixtures/manual-smtp.html` is a
working example, referenced as `"templatePath": "fixtures/manual-smtp.html"`.

## Add a better-auth social provider

Microsoft is the only social provider wired in, but better-auth supports others, and adding one
touches four places:

1. The `socialProviders` block of
   [`better-auth.factory.ts`](../packages/engine/src/auth/better-auth/better-auth.factory.ts):
   add the provider beside `microsoft`, built from its own settings and only when they are set.
   The library's provider reference lists the options each one takes.
2. The provider's settings in `AppConfig` and `validateBetterAuthConfig`
   ([`app.config.ts`](../packages/engine/src/config/app.config.ts)), all-or-none like the Microsoft
   triple, with `.env.dist` and both engine services in `docker-compose.yml` updated to match.
3. A flag for the panel, the way `VITE_AUTH_MICROSOFT_ENABLED` is derived from the Microsoft
   settings in
   [`admin-panel-static.ts`](../packages/engine/src/admin-panel/admin-panel-static.ts), listed in
   [`admin-panel-runtime-config.ts`](../packages/engine/src/admin-panel/admin-panel-runtime-config.ts)
   and read in
   [`auth-config.ts`](../packages/admin-panel/src/services/auth/auth-config.ts). The flag is a
   boolean; the client secret is never rendered.
4. A button in the panel's `SignInPage`, calling `authClient.signIn.social({ provider })`.

The guard, the audit trail and the admin endpoints never see the provider, so they do not change.
Two things apply to the new provider automatically, and both are decisions to make deliberately:

- **Invite-only.** The user-creation hook covers a social implicit sign-up, so a person with no
  pending invitation for their email is refused. The email the provider reports is what the
  invitation is matched against, so accept only a provider whose email claim you trust. Unlike
  an email sign-up, which must send the mailed invitation's id, a social sign-up is trusted on the
  provider's word alone.
- **2FA.** The engine's TOTP is opt-in and needs a password to turn on, so a user who signs in
  only through the provider has no engine-side second factor. Require MFA at the provider.

Register `<BETTER_AUTH_URL>/v1/auth/callback/<provider>` as the redirect URI with the provider.

## Add a package

`pnpm-workspace.yaml` picks up `packages/*` and `packages/shared/*`. The root scripts fan out with
`pnpm -r --if-present run <script>`, so a new package joins `lint`, `typecheck`, `build` and the test
suites the moment it defines those script names — there is no central list to update. A package
that typechecks against `@tsh/ddl-schema`'s `dist` must not build it inside its own `typecheck`:
`@tsh/ddl-schema`'s `typecheck` script is its build and runs before any dependent's, and a second
`rm -rf dist` under a running `tsc` fails whichever package loses the race.

Keep new shared contracts framework-free, as `@tsh/ddl-schema` is: it is what allows the workflow
format to be consumed without dragging NestJS along.
