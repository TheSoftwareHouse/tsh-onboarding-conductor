---
id: sending-customer-data
title: Sending customer data
sidebar_label: Sending customer data
description: Send a customer's collected data to your own endpoint with a send-customer-data step, and handle the duplicates and the 502 a failed delivery can cause.
---

→ To send a customer's collected data to your own system, add a `send-customer-data` step after `create-customer`, set your endpoint in the `http_customer_data` connector settings, and make your endpoint store the data keyed by the `Idempotency-Key` header, replacing what it holds under a key it has seen. If your endpoint does not acknowledge the data, the submit answers `502` and the front end or BFF submits the same step again.

## The workflow fragment

```json
{ "name": "register", "type": "create-customer", "edges": { "success": "send_customer" } },
{
  "name": "send_customer",
  "type": "send-customer-data",
  "config": {
    "connector": {
      "fieldMapping": { "email": "email", "firstName": "firstName", "dateOfBirth": "dateOfBirth" }
    }
  },
  "edges": { "success": "approved" }
}
```

`fieldMapping` is required and maps a key of the request body's `data` to a collected field. Each field must be persisted by a step that every path to this one passes through. The step collects nothing, so the client submits it with `{}`.

The workflow does not load unless a customer exists when the step runs: either `create-customer` comes before it on every path, or the workflow declares `"customer": { "mode": "requires-existing" }` at the root.

## Configure the endpoint

The endpoint is a connector setting, not part of the workflow, so an operator can change it without publishing a new version. Set it in the admin panel's Connectors tab, or with `PUT /v1/admin/connectors/http_customer_data`:

```json
{
  "settings": {
    "url": "https://crm.example.com/onboarding/customers",
    "authorizationHeader": "Bearer <token>"
  }
}
```

| Setting               | Required | Meaning                                                              |
| --------------------- | -------- | -------------------------------------------------------------------- |
| `url`                 | yes      | Absolute `http` or `https` URL, with no credentials and no fragment. |
| `authorizationHeader` | no       | Secret. Sent unchanged as the `Authorization` header.                |

In production the URL must be `https`. Elsewhere `http` is accepted, so a stack in Docker can reach a test receiver on your machine. A missing or invalid `url` answers `503 CONNECTOR_NOT_CONFIGURED` on the submit.

## What your endpoint receives

One `POST` with `Content-Type: application/json`:

```http
POST /onboarding/customers
Content-Type: application/json
Idempotency-Key: 01a2408b-90f8-7642-929a-ee9cd223e070:send_customer
Authorization: Bearer <token>
```

```json
{
  "onboardingId": "01a2408b-90f8-7642-929a-ee9cd223e070",
  "customerId": "01a2408b-9159-759c-8f61-0b16e4bb0098",
  "externalId": "crm-4711",
  "data": {
    "email": "jan.kowalski@example.com",
    "firstName": "Jan",
    "dateOfBirth": "1990-04-12"
  }
}
```

The ids differ on every run. `externalId` is `null` when the onboarding started without one, and `Authorization` is present only when you set `authorizationHeader`. `Idempotency-Key` is `<onboardingId>:<step name>`. The request is not signed, and redirects are not followed.

Answer with any `2xx` once you have stored the data. Anything else is a failed delivery: a `3xx`, `4xx` or `5xx`, a connection error, or no answer within `HTTP_CONNECTOR_TIMEOUT_MS`.

## Store the data under its `Idempotency-Key`

Your endpoint can receive the same delivery twice. This happens when your answer arrives too late and the step is submitted again, when the step's retry policy repeats the call, or when your `2xx` reaches the engine but its database commit then fails. Store the customer's data under its `Idempotency-Key`, and when a key you have already stored arrives again, replace what you hold under it with the new data and answer `2xx`. Do not keep the first copy and ignore the repeat: a workflow that loops back through the step, for a correction, sends the corrected data under the same key.

## When delivery fails

A failed delivery stops the onboarding on the step. The submit answers:

```json
{
  "code": "CUSTOMER_DATA_DELIVERY_FAILED",
  "message": "CUSTOMER_DATA_DELIVERY_FAILED"
}
```

The step's retry and fallback policy runs first, as for any connector. When it gives up, the submit rolls back and the onboarding stays on the step.

A BFF or front end that receives this `502` on a `send-customer-data` step should treat it as "try again": submit the same step again with `{}`, after a pause. Do not show the person an error about their own data, and do not treat the onboarding as failed. Once your endpoint answers `2xx`, the resubmit moves the onboarding on, and your endpoint sees the same `Idempotency-Key` it saw before.

The operator sees the failure in the activity log as `customer_data.delivery_failed`, with the step, the connector, the reason (`timeout`, `network` or `status`) and, for `status`, the response status. It never carries a field value, the URL or your response. An acknowledged delivery leaves a `customer_data.delivered` row and a record with its time.

## Keeping or dropping the data

By default the Conductor keeps the data it collected after you have it. Add `localRecord` to the step to choose, per step:

```json
{
  "name": "send_customer",
  "type": "send-customer-data",
  "config": {
    "localRecord": "essentials",
    "connector": { "fieldMapping": { "email": "email" } }
  },
  "edges": { "success": "approved" }
}
```

- `full` keeps the collected data and uploaded documents.
- `essentials` drops them once the onboarding has finished, whether it ends `approved`, `rejected` or `invalid`. The data stays available while the onboarding runs, so later steps still see it.
- Without `localRecord`, the organization's setting applies (Organization page, **Customer data**). The value is read when your endpoint acknowledges the data, so changing the setting later does not affect a send already made.

If any acknowledged send of an onboarding chose `essentials`, the record is dropped, even when a later send chose `full`. A failed send drops nothing. Only that onboarding is affected; the customer's other onboardings keep their data.

A drop never removes the customer's essentials: the customer ID, external ID, the agreement versions the customer accepted with their dates, the document expiry when a KYC step approved one (a date, "No expiry" for a document without one, or "Not known"), and the list of onboardings with their outcomes. A later workflow for the same customer can route on the expiry and the accepted agreements, so the customer does not repeat what you already hold.

An operator sees `customer_data.local_record_dropped` in the activity log, and the customer's details page says the data was sent on and is not kept. If a document file cannot be deleted, `customer_data.document_erase_failed` names it; nothing retries it yet, so an operator has to follow that up. The `submittedData` that callback entries in the activity log carry is not removed by a drop.

## Where to go next

- The [API reference](/api) describes the submit route and its `502`.
- [Announcing a new customer](./announcing-a-new-customer.md) sends only the ids, with an `http-call` step.
