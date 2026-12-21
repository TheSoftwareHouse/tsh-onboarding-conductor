# Generic HTTP request connector

The `http_request` connector performs one synchronous outbound HTTP call per step, driven entirely
by the connector declaration's `config` object. Integrating a provider whose API is a plain JSON
request/response therefore needs no engine code.

```json
{
  "name": "customer_registration",
  "id": "http_request",
  "type": "custom",
  "order": 1,
  "fieldMapping": { "customerEmail": "email", "customerAge": "age" },
  "config": {
    "request": {
      "method": "POST",
      "url": "{{secrets.kycProvider.baseUrl}}/v1/customers",
      "headers": { "Authorization": "Bearer {{secrets.kycProvider.token}}" },
      "query": { "onboarding": "{{execution.onboardingId}}" },
      "body": { "email": "{{payload.customerEmail}}", "age": "{{payload.customerAge}}" },
      "timeoutMs": 5000
    },
    "response": {
      "errorsPath": "errors",
      "errorStatuses": [401, 403]
    }
  }
}
```

The config is validated when workflows are loaded, so a malformed declaration fails engine startup
rather than a user's onboarding.

## `request`

| Key         | Required | Notes                                                                                    |
| ----------- | -------- | ---------------------------------------------------------------------------------------- |
| `method`    | yes      | One of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, uppercase                                |
| `url`       | yes      | Must resolve to an absolute `http:`/`https:` URL                                         |
| `headers`   | no       | String values only                                                                       |
| `query`     | no       | String values only; a value resolving to `null`/`undefined` omits the parameter          |
| `body`      | no       | Any JSON value; rejected for `GET` and `DELETE`                                          |
| `timeoutMs` | no       | 100–30000, defaults to `HTTP_CONNECTOR_TIMEOUT_MS`                                       |
| `sign`      | no       | `true` signs the request with the organisation's secret; rejected for `GET` and `DELETE` |

Omitting `body` on a body-carrying method sends the whole mapped payload as the JSON request body,
which is the zero-config way to forward a step's fields. `Content-Type: application/json` is set
whenever a body is sent unless the declaration sets its own.

### Signing

`"sign": true` makes the call a notification the Conductor vouches for (ADR 0078). The connector signs
the exact body it sends with the organisation's signing secret, in the Standard Webhooks format the
client outbox and `http_customer_data` use, and adds `webhook-id` (`<onboardingId>:<stepName>:` plus the
SHA-256 of the body, so a retry keeps it and a later run of the step with other data gets a new one), `webhook-timestamp` and `webhook-signature`. A declaration that
signs may not set any of those three headers itself; the check ignores case. If the secret cannot be
read, the call fails and nothing is sent.

Signing is off by default. Turn it on only for an endpoint of the organisation's own back end: a
third party that receives a signed request could forward it to that back end, where it would pass
verification.

## `response`

| Key             | Required | Notes                                                                       |
| --------------- | -------- | --------------------------------------------------------------------------- |
| `errorsPath`    | no       | Dotted path to the field-errors object in a 4xx body, defaults to `errors`  |
| `errorStatuses` | no       | 4xx codes to treat as hard errors instead of invalid data, defaults to `[]` |

Outcome mapping:

- `2xx` — the connector accepts and the step proceeds.
- `4xx` — retryable invalid data. Field errors are read from `errorsPath` and are expected to be
  keyed by **payload** key; each key is translated back to its workflow field name through the
  step's `fieldMapping`. Unmatched keys pass through unchanged, and a response with no usable
  errors object yields `{ "_connector": ["HTTP_CONNECTOR_REQUEST_REJECTED"] }`.
- anything else — `3xx`, `5xx`, a network failure or a timeout throws `HttpConnectorRequestFailedError`.

List a status in `errorStatuses` when it means "the integration is misconfigured" rather than "the
user's data is wrong" — `401` and `403` are the usual candidates, since reporting those as field
errors would blame the end user for a rotated credential.

## Placeholders

Placeholders are `{{ <namespace>.<path> }}` and only three namespaces exist:

| Namespace                                              | Resolves to                                                                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payload.<key>`                                        | A key of the step's `fieldMapping`                                                                                                                                                        |
| `secrets.<alias>.<key>`                                | An entry of the `HTTP_CONNECTOR_SECRETS` map                                                                                                                                              |
| `execution.onboardingId`, `execution.stepName`         | The current execution identity                                                                                                                                                            |
| `execution.customerId`, `execution.customerExternalId` | The onboarding's customer and its external ID, or `null` before the customer exists. A `null` resolves as `null` when the placeholder is the whole string and fails when embedded in text |

Onboarding data is deliberately reachable only through `fieldMapping`, so there is no `context`
namespace — every field a request sends must be declared on the step.

A placeholder that is the entire string keeps the resolved value's JSON type, so
`"age": "{{payload.customerAge}}"` sends a number. A placeholder embedded in surrounding text is
string-interpolated and must resolve to a scalar.

In `request.url`, every `execution.*` value is percent-encoded (`encodeURIComponent`): a customer
external ID of `a/b?c#d` reaches the server as the single path segment `a%2Fb%3Fc%23d`, and cannot
add a path segment, a query or a fragment. A value of exactly `.` or `..` fails the call, because a
URL parser reads either as navigation. `payload` and `secrets` values, and everything in
`request.query`, `request.headers` and `request.body`, are not changed by this: `request.query`
values are encoded when the query string is built, and the rest is not part of the URL.

## Announcing a new customer

To tell the consumer's endpoint about a new customer, put an `http-call` step after the `create-customer` step and send `{{execution.customerId}}`, `{{execution.onboardingId}}` and `{{execution.customerExternalId}}` in its body, with `"sign": true` so the consumer can verify it came from the Conductor. `test/customer-created-notification.e2e-spec.ts` is the executable example ([spec](../test/customer-created-notification.e2e-spec.ts)); the reader-facing version is the guide "Announcing a new customer" on the documentation site.

- The call fires on the client's submit of the `http-call` step, not on the `create-customer` submit. A front end or BFF must submit the field-less step with `{}`.
- Write `{{execution.customerExternalId}}` as a whole JSON value. It is `null` when no external ID was passed at start; embedded in text it fails the call.
- Do not put the call on the step that creates the customer. A connector on that step sees `customerId: null`, because the customer is created only after the step is accepted (ADR 0057 section 1).
- One step calls one endpoint. To reach several targets, the consumer fans out, or the workflow chains several `http-call` steps.
- The `notify` step type does not do this. It delivers an e-mail or SMS to the person, and its delivery adapters read only their mapped `payload` keys, never `execution.*`.

## Secrets

Values that must not live in workflow JSON come from the `HTTP_CONNECTOR_SECRETS` environment
variable, a JSON object of aliases to string maps. This connector declares no `settingsSchema`,
so it is deliberately **not** operator-configurable and never appears on `/v1/admin/connectors`:
its aliases and keys are named by workflow JSON rather than by the adapter, so they are
deployment configuration, changed with a deploy rather than over the admin API.

```bash
HTTP_CONNECTOR_SECRETS='{"kycProvider":{"baseUrl":"https://api.example.com","token":"s3cr3t"}}'
```

Every `{{secrets.*}}` reference is checked against this map at workflow-load time, so a missing
secret fails startup. Resolved URLs, headers and bodies are never logged.

## Not supported

Async provider callbacks (`"async": true`), retries and backoff, writing the response body back
into the onboarding context, and non-JSON request or response bodies.
