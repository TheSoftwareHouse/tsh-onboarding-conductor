# The step-type vocabulary

Twenty-one built-in types, what each one exposes as ports, what it collects, and what it publishes to
the document contract. `docs/IMPLEMENTATION.md` §2.1 is the specification; this file is the lookup
table for authoring, and every value in it is derived from
`packages/shared/ddl-schema/src/step-types/`.

Dump the exact config schema for a type rather than guessing at a key:

```bash
node -e "const d=require('./packages/shared/ddl-schema/dist/index.js');for(const t of d.listStepTypes())if(t.type===process.argv[1])console.log(JSON.stringify(t.buildConfigSchema(),null,2))" <type>
```

(If that errors with `MODULE_NOT_FOUND`, run `pnpm --filter @tsh/ddl-schema build` first.)

## The table

`config*` marks a required config key. "Fields" are the field names the type contributes to its own
entry step — those names are what a `when`, a `fieldMapping` and a submit body use.

| Type                        | Ports                                                                                                            | Required config                                                                                     | Fields it contributes                                                                                                               |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `form`                      | `success`                                                                                                        | `fields`                                                                                            | whatever `fields` declares; `canonical` maps a field to a canonical role                                                            |
| `contact-details`           | `success`                                                                                                        | —                                                                                                   | `email`, `phoneNumber` (each `required` \| `optional` \| `omitted`, default `required`)                                             |
| `consents`                  | `success`                                                                                                        | `consents`                                                                                          | per entry: `<key>Version` when `version` is set, plus `<key>Accepted` / `<key>Acknowledged` / `<key>Consent` from `acknowledgement` |
| `identity-profile`          | `success`                                                                                                        | `nationalities`                                                                                     | `firstName`, `middleNames`, `lastName`, `dateOfBirth`, `nationality`                                                                |
| `address`                   | `success`                                                                                                        | `countries`                                                                                         | `street`, `town`, `postCode`, `country`, plus `street2` / `region` when enabled; `prefix` prefixes them all                         |
| `questionnaire`             | `success`                                                                                                        | `sections`                                                                                          | the preset items of each section (below)                                                                                            |
| `document-choice`           | one per `documents[].type`                                                                                       | `documents`                                                                                         | `documentType` (rename with `field`) and `<docType>IssuingCountry` per entry                                                        |
| `document-capture`          | `success`                                                                                                        | `document`                                                                                          | `<docType>Document`, or `<docType>Front` + `<docType>Back` when `sides: 2`                                                          |
| `selfie-capture`            | `success`                                                                                                        | —                                                                                                   | `selfieDocument` (rename with `field`)                                                                                              |
| `otp-verify`                | `verified`, `refused`                                                                                            | `connector`                                                                                         | `verificationCode` on the `verify` sub-step, never persisted                                                                        |
| `kyc-identity-verification` | `verified`, `review`, `retry.IDENTITY`, `retry.SELFIE`, `retry.APPLICANT_DATA`, `retry.QUESTIONNAIRE`, `refused` | `connector`, `sourceKey`, `maxAttemptsPerDocSet`; optional `levelName`, `questionnaireDefinitionId` | `kycOutcome`, `kycRetryStep`, `kycReasonCodes`, `kycCustomerMessage`, `kycAttemptCount`                                             |
| `decision`                  | one per `branches[].port`, plus `default` when `fallback: true`                                                  | `branches`                                                                                          | none — costs an empty POST                                                                                                          |
| `risk-score`                | one per `bands[].port`, plus `default` when `fallback: true`                                                     | `rules`, `bands`                                                                                    | none — costs an empty POST                                                                                                          |
| `manual-review`             | `approve`, `reject`, `invalid` (optional)                                                                        | —                                                                                                   | none                                                                                                                                |
| `http-call`                 | `success`                                                                                                        | `request`                                                                                           | none                                                                                                                                |
| `notify`                    | `success`                                                                                                        | `connector`, `recipientField`                                                                       | none                                                                                                                                |
| `send-customer-data`        | `success`                                                                                                        | `connector` with a non-empty `fieldMapping`                                                         | none                                                                                                                                |
| `connector-call`            | `success`, plus `rejected` when a connector declares `canReject`                                                 | `connectors`                                                                                        | whatever `fields` declares                                                                                                          |
| `wait-for-external`         | `received`                                                                                                       | `fields`                                                                                            | whatever `fields` declares                                                                                                          |
| `create-customer`           | `success`                                                                                                        | optional `acceptExisting` (boolean)                                                                 | —                                                                                                                                   |
| `create-business`           | `success`                                                                                                        | none                                                                                                | —                                                                                                                                   |
| `custom`                    | none — its `transitions` name compiled step names                                                                | `transitions`                                                                                       | whatever `data` declares                                                                                                            |
| `terminal`                  | none                                                                                                             | `outcome` (`approved` \| `rejected` \| `invalid`)                                                   | none                                                                                                                                |

`create-customer` publishes the workflow's customer: the compiler turns it into the root `customer` as `creates`, or as `either` when `acceptExisting` is `true`. A workflow with no such step that must start for an existing customer declares `"customer": { "mode": "requires-existing" }` at the root, with no `step`. The compiler refuses that root beside a `create-customer` step (`INVALID_VALUE` at `customer.mode`), a hand-written root that disagrees with the step (`customer.step` or `customer.mode`), and a `step` on a `requires-existing` root (`customer.step`).

`send-customer-data` binds a `customer_data_delivery` connector (default `http_customer_data`) and sends exactly its `fieldMapping`, a payload key to a persisted field of a dominating step; the mapping is required and must not be empty (`INVALID_VALUE`). It collects nothing, so the client submits it with `{}`. The workflow fails to load with `INVALID_VALUE` at `steps[i]` unless the root `customer` is `requires-existing` or the `create-customer` step comes before it on every path. The endpoint is a connector setting, not step config; see `packages/docs/docs/guides/sending-customer-data.md`. Optional `localRecord` (`full` or `essentials`, anything else is `INVALID_VALUE`) chooses what the local record keeps once the onboarding finishes: `essentials` drops the onboarding's collected data and uploaded documents, in any terminal state, after a delivery this step acknowledged. Without it the organization's setting applies, read when the delivery is acknowledged. The compiler publishes it as a root `localRecords` entry naming the step; do not write that root key by hand.
`create-business` publishes the workflow's business: the compiler turns it into the root `business` as `creates`. A document holds at most one, and none beside a customer declaration: a `create-business` step with a `create-customer` step or a root `customer` fails with `INVALID_VALUE` at the `create-business` step, and a hand-written root `business` that disagrees with the step fails at `business.step`.

Composable types — the only ones that may appear in another step's `include` — are `form`,
`contact-details`, `consents`, `identity-profile`, `address` and `questionnaire`.

**Reach for the type that owns the data, not for `form`.** A specialized type publishes _canonical_
fields — the contract a later step consumes by role — while a `form` publishes only what its
`canonical` block maps, so a `form` that happens to collect an `email` is invisible to anything
asking for the canonical one. Email or phone is `contact-details` (each independently `required`,
`optional` or `omitted`, so a step that wants the address alone sets `"phoneNumber": "omitted"`);
terms, privacy notices and marketing opt-ins are `consents`; name and date of birth
`identity-profile`; a postal address `address`; KYC questions `questionnaire`. Each is either the
step's own `type` or a fragment in another step's `include`, which is how one screen collects
contact details and the consents that go with them. `form` is the type for what none of them covers.

## Optional config, per type

The table above lists what a type **requires**. These are everything else it accepts; anything not
listed for a type is `UNKNOWN_PROPERTY`.

| Type                        | Optional config                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `form`                      | `canonical`                                                                                  |
| `contact-details`           | `email`, `phoneNumber` (each `required` \| `optional` \| `omitted`, default `required`)      |
| `consents`                  | —                                                                                            |
| `identity-profile`          | `middleNames` (default `optional`), `maxNameLength`, `minAgeYears`, `maxAgeYears`            |
| `address`                   | `street2`, `region`, `maxStreetLength`, `maxTownLength`, `maxPostCodeLength`, `prefix`       |
| `questionnaire`             | —                                                                                            |
| `document-choice`           | `field` (default `documentType`)                                                             |
| `document-capture`          | `sides` (`1` \| `2`, default `1`), `contentTypes`, `maxSizeBytes`                            |
| `selfie-capture`            | `field` (default `selfieDocument`), `contentTypes`, `maxSizeBytes`                           |
| `otp-verify`                | `channel` (`sms` \| `email`) , `recipientField`, `codeField`, `codePattern`, `resendReasons` |
| `kyc-identity-verification` | —                                                                                            |
| `decision`                  | `fallback`                                                                                   |
| `risk-score`                | `fallback`                                                                                   |
| `manual-review`             | —                                                                                            |
| `http-call`                 | `connector`, `response`, `fieldMapping`                                                      |
| `notify`                    | —                                                                                            |
| `send-customer-data`        | `localRecord` (`full` \| `essentials`)                                                       |
| `connector-call`            | `fields`, `canonical`                                                                        |
| `wait-for-external`         | —                                                                                            |
| `create-customer`           | —                                                                                            |
| `create-business`           | —                                                                                            |
| `custom`                    | `status`, `data`, `connectors`, `scoring`                                                    |
| `terminal`                  | —                                                                                            |

## Presets

`nationalities` and `countries` take a literal ISO alpha-2 array or one of two preset names:
`eea` (30 states) and `eea-id-card-issuers` (28 — Denmark and Ireland issue no national ID card).

`questionnaire.sections` takes any of `purpose`, `employment`, `funds`, `declarations`:

| Section        | Fields, with the provider path each maps to                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `purpose`      | `accountPurpose` → `purpose.account_purpose`                                                                                                                        |
| `employment`   | `employmentStatus` → `employment.employment_status`, `occupationGroup` → `employment.occupation_group` (ISCO-08), `occupationTitle` → `employment.occupation_title` |
| `funds`        | `sourceOfFunds` → `funds.source_of_funds`, `monthlyIncomingBand` → `funds.monthly_in_band`, `monthlyOutgoingBand` → `funds.monthly_out_band`                        |
| `declarations` | `pepSelfDeclared` → `declarations.pep_self_declared`                                                                                                                |

A `consents` entry is `{ key, version?, acknowledgement?, required? }` — `key` is required and names
the fields (`<key>Version`, `<key>Accepted`), `version` pins the document revision and is what
produces the `<key>Version` field at all, `acknowledgement` is `accepted` (default) | `acknowledged`
| `consent`, and `required: false` makes the acknowledgement optional.

Uploads default to `image/png`, `image/jpeg`, `application/pdf` (a selfie: no PDF) and 10 MiB;
override per step with `contentTypes` and `maxSizeBytes`. A capture feeding `veriff_kyc` sets
`contentTypes` to images only: Veriff takes a PDF only once enabled on the account, and the engine
refuses one at submit time with `UNSUPPORTED_CONTENT_TYPE` on the field.

**Document type strings are not validated anywhere.** `document-choice`'s `documents[].type` and
`document-capture`'s `document` are free strings that travel verbatim to the provider as Sumsub's
`idDocType`. `PASSPORT`, `ID_CARD`, `DRIVERS_LICENSE` and `SELFIE` are that vocabulary, not an enum
the DDL enforces — a typo compiles, and the only thing that catches it is the separate rule that
every offered option needs a matching capture step. They also drive field naming, so `ID_CARD`
becomes `idCardFront` / `idCardIssuingCountry`.

## Composition

**`include`** merges a composable type's fields into this step's entry step. Own fields first, then
each fragment in declared order — that is the order the client renders. A name collision between
the step and a fragment is `DUPLICATE_FIELD_NAME` at `steps[i].include[j]`.

**`edges`** maps a port to a step name, or to an ordered arm list. Every non-optional port must be
wired; an unwired one, or a key naming a port the type does not expose, is `INVALID_TRANSITIONS` at
`steps[i].edges.<port>`. An edge names an **authored** step; the compiler resolves it to that
step's entry compiled step, so `"capture_id_card"` reaches `capture_id_card_front` on its own.

```jsonc
"edges": {
  "success": [
    { "when": { "field": "country", "equals": "FR" }, "target": "domestic_check" },
    { "target": "international_check", "webhook": { "notify": false } } // unconditional, so last
  ]
}
```

At most one arm may lack a `when`, and it must come last — but a list may equally be **all**
conditional, and then no fallback is missing. With no arm matching, a submit ends the onboarding
`invalid` and a `manual-review` trigger is refused with `MANUAL_TRANSITION_NOT_AVAILABLE`; a
document that wants either outcome writes the conditional arms alone, as
`conditional-fields-and-transitions` does on its review steps. `webhook: { notify: false }` on an arm is the only
place an outbound-notification opt-out can be written.

**`substeps`** renames a generated sub-step. `otp-verify` named `send_phone_code` compiles to
`send_phone_code`, `send_phone_code_verify` and `send_phone_code_resend`; `"substeps": {"verify":
"verify_phone_code", "resend": "resend_phone_code"}` restores names a client already knows. A key
the type does not produce is `INVALID_VALUE` at `steps[i].substeps.<key>`. Two-sided
`document-capture` uses keys `front` and `back`.

**`scoring`** on any step attaches `[{ score, when?, add }]` to the compiled step whose submit
decides the outcome — the entry step, or the check for `otp-verify`. `terminal` and `risk-score`
refuse the list. Routing on the result needs no `risk-score` step: a conditional edge's `when` takes
a score leaf.

A transition's `when` may also take a **`customer` leaf**, which reads what is stored on the
onboarding's customer: `{ "customer": "documentExpiry", "isSet": true }`,
`{ "customer": "documentValidDays", "gte": 30 }` (one of `gte` / `gt` / `lte` / `lt`, whole UTC days
until expiry; a termless document passes any lower bound, an unknown expiry matches nothing) and
`{ "customer": "agreementAccepted", "key": "<agreement key>" }`. Use it to route on an expired
document or an accepted agreement. `workflows/fixtures/customer-essentials-followup.workflow.json` is
the worked example.

**`risk-score`** has no fixture anywhere in the repository, so there is nothing to copy. Its grammar:

```jsonc
{
  "name": "score_risk",
  "type": "risk-score",
  "config": {
    "rules": [{ "score": "risk", "when": { "field": "country", "in": ["RU"] }, "add": 40 }],
    "bands": [{ "port": "refer", "score": "risk", "gte": 40 }], // exactly one comparator per band
    "fallback": true, // adds the `default` port
  },
  "edges": { "refer": "manual_review", "default": "provision" },
}
```

A band takes exactly one of `gte` / `gt` / `lte` / `lt`; two is `INVALID_VALUE`. Bands are tried in
declared order, first match wins. `port` may not be the literal `default`, which is reserved for the
`fallback` port, and a repeated port is `DUPLICATE_TRANSITION`. A rule's `add` is a **non-zero**
integer and its `score` must name a score declared in the document's **root** `scoring` object.

**`meta`** is a free-form object on the root and on any step; carried, never read.

## What the contract carries between steps

Every step's publications are assembled before any step compiles, scoped to that step's
**ancestors** — the steps with an edge path to it. A capture step placed after the check never
reaches the check's upload table.

| Published by                          | What                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `identity-profile`                    | canonical `firstName`, `middleNames`, `lastName`, `dateOfBirth`, `nationality` |
| `address`                             | canonical `street`, `street2`, `town`, `region`, `postCode`, `country`         |
| `contact-details`                     | canonical `email`, `phoneNumber`                                               |
| `form` / `connector-call`             | whatever `canonical` maps                                                      |
| `document-capture` / `selfie-capture` | one captured document per upload, with its doc set type and side               |
| `document-choice`                     | one document option per entry, with its issuing-country field                  |
| `questionnaire`                       | one item per field, with its provider path                                     |

Two steps claiming one canonical role is `DUPLICATE_FIELD_NAME`.

`kyc-identity-verification` consumes all of it. It requires canonical `firstName`, `lastName`,
`dateOfBirth`, `nationality`, `country`, `street`, `town`, `postCode`, at least one questionnaire
item and at least one captured document — every one of them from an ancestor. Any gap is
`INVALID_VALUE` at load, which is the check working. A document option offered by a
`document-choice` that no capture step collects is also `INVALID_VALUE`.

## Connector bindings

A type that calls a connector declares a slot; a binding outside it is `INVALID_VALUE` at
`steps[i].config.connector`.

| Type                        | Accepts                                                              | Default              |
| --------------------------- | -------------------------------------------------------------------- | -------------------- |
| `otp-verify`                | `otp_verification`                                                   | —                    |
| `kyc-identity-verification` | `kyc`                                                                | —                    |
| `notify`                    | `email_delivery`, `sms_delivery`                                     | —                    |
| `send-customer-data`        | `customer_data_delivery`                                             | `http_customer_data` |
| `http-call`                 | `custom`                                                             | `http_request`       |
| `connector-call`            | no slot — full declarations, exactly as a compiled step carries them | —                    |

A binding carries `name` (a label for the connector inside the compiled step, independent of `id`),
`id` (the adapter) and `type` (the capability). Only **`type`** is checked, and only against the
slot; the `id` is never checked against the adapter registry until the engine boots.

`type` is optional, and **every checked-in document omits it**, taking the slot's default — correct
whenever the id you named is of that default capability. The cost is that an id of a _different_
capability compiles clean and fails at boot with `WORKFLOW_CONNECTOR_DECLARATION_INVALID`. Declaring
`type` moves that failure to compile time, which is worth doing when the slot accepts more than one
capability (`notify`) and you are not copying a working example.

`http-call` is the exception and has its own idiom: its slot admits one adapter and defaults to it,
so the whole `connector` object is optional and the repo writes only a label —
`"connector": { "name": "account_provisioning" }`.

Every binding also takes the failure policy: `errorHandler`, `retry` (`maxAttempts` 1–5, `delayMs`
0–5000) and up to three `fallback` entries of the same capability with different `id`s. What the
author may add beside the derived keys differs: `otp-verify` accepts extra `fieldMapping` keys;
`kyc-identity-verification` and `notify` accept extra `fieldMapping` and `config` (a
provider-specific key belongs under `connector.config`, not on the step); `http-call` accepts none, and `send-customer-data` accepts only `fieldMapping`.
An addition that would override a derived key is refused.

`sumsub_kyc` takes one such key, `existingApplicantLevel`: what to do when the customer's Sumsub
applicant already sits on a level other than the step's `levelName`. `"refuse"`, the default,
answers the submit with `400 INVALID_STEP_DATA` (`KYC_APPLICANT_LEVEL_MISMATCH`) and uploads
nothing; `"move"` moves the applicant to the step's level first. Set `"move"` only in a flow meant to
take a verified customer to another level, such as enhanced due diligence, as
`"connector": {"id": "sumsub_kyc", "config": {"existingApplicantLevel": "move"}}` (ADR 0063).

Every registered adapter id, by `type`:

| `type`                   | Built-in                           | Fixture mocks                                         |
| ------------------------ | ---------------------------------- | ----------------------------------------------------- |
| `kyc`                    | `sumsub_kyc`, `veriff_kyc`         | `mock_kyc_1`, `mock_kyc_2`, `mock_sumsub_file_upload` |
| `otp_verification`       | `twilio_sms_otp`, `smtp_email_otp` | `mock_otp`                                            |
| `email_delivery`         | `sendgrid_email`, `smtp`           | `mock_email_delivery`                                 |
| `customer_data_delivery` | `http_customer_data`               | `mock_customer_data_delivery`                         |
| `custom`                 | `http_request`                     | `mock_async_callback`                                 |

Each OTP adapter serves one channel: `twilio_sms_otp` for `sms`, `smtp_email_otp` for `email`.
The step derives `operation` (`send` or `check`) and `channel` onto each declaration, so a flow
names the adapter and nothing else; an adapter of the other channel fails at startup. Switching
provider is an edit to the `id`, and a `fallback` entry must be a provider of the same channel.

`email_delivery` is the only capability with two non-mock adapters doing the same job, so it is
the only one whose `fallback` chain can be built outside `fixtures/`.

Error handler ids: `fallback_on_error` (the default), `retry_then_fallback`, `continue_on_error`.
To re-read the registry, match constructor-registered ids too — several adapters register through a
base class, and a `readonly id =` grep silently misses every one of them:

```bash
grep -rnE "readonly (id|type) = |super\('" packages/engine/src/connectors/adapters packages/engine/src/connectors/error-handlers
```

`packages/engine/src/connectors/adapters/README.md` carries the same list in prose.

What the `notify` adapters demand of the binding differs, and is not derivable from the slot:

| Adapter          | Needs in `fieldMapping` (payload)                                                                                      | Needs in `config` |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `sendgrid_email` | `templateId` — payload only, so pin a constant with a `persist: false` field whose `validation.oneOf` is the single id | —                 |
| `smtp`           | `subject`                                                                                                              | `templatePath`    |

## `http-call`'s request template

`config.request` is `{ method, url, headers?, query?, body?, timeoutMs?, sign? }` and `config.response` is
`{ errorsPath?, errorStatuses? }` (`errorStatuses` takes 4xx codes only). `config.fieldMapping`
renames the source field behind a `{{payload.<key>}}`; every placeholder the request references
becomes a mapping key on its own, so a placeholder with no source fails at load. Placeholders come from exactly three namespaces —
`{{payload.<key>}}` (a `fieldMapping` key on this step), `{{secrets.<alias>.<key>}}` (an entry of
`HTTP_CONNECTOR_SECRETS`, checked at load) and `{{execution.onboardingId}}` /
`{{execution.stepName}}`. There is deliberately no `context` namespace: everything sent to a third
party is declared on the step. `sign: true` signs the request with the organisation's secret, as a
notification; set it only for a call to the organisation's own back end (never a provider), never on
`GET`/`DELETE`, and never beside a declared `webhook-*` header.

**Omit `config.fieldMapping` in the normal case.** Every `{{payload.<key>}}` the request references
becomes a mapping key on its own, resolved to the contract field of the same name — the built-in
flow declares no `fieldMapping` and compiles to `{"firstName": "firstName", "lastName": "lastName",
…}`. Declare it only to point a payload key at a _differently named_ source field; a placeholder
that resolves to no field at all fails at load. Full contract:
`packages/engine/docs/http-request-connector.md`.

## Reaching for the escape hatches

`connector-call` when the connector has no specialized type — a fixture mock, a provider integrated
by declaration alone. It collects `fields` (and takes `include` and `canonical` like `form`) and
declares `connectors` in full.

`custom` when nothing else fits. It carries one compiled step verbatim — `status`, `data`,
`connectors`, `scoring`, `transitions` naming **compiled step names**, not ports. Its config is
validated against the compiled schema's own definitions, so a mistake is reported at
`steps[i].config.…`. Everything `docs/EXTENDING.md` → "Add a workflow" says about the compiled form
applies verbatim inside it.
