---
id: sending-customer-data
title: Sending customer data
sidebar_label: Sending customer data
description: Send a customer's collected data to your own endpoint, write it as a file to a bucket, or keep it in the Conductor, with a send-customer-data step, and handle the duplicates and the 502 a failed delivery can cause.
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

`fieldMapping` is required and maps a key of the request body's `data` to a collected field. Each field must be persisted by a step that every path to this one passes through, and should be required there: the step has no optional mapping, so a mapped field the customer skipped fails the send. The step collects nothing, so the client submits it with `{}`.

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
Idempotency-Key: 01a297c8-bcb9-74b7-ad10-98d03fb8a871:send_customer
webhook-id: 01a297c8-bcb9-74b7-ad10-98d03fb8a871:send_customer:<SHA-256 of the body>
webhook-timestamp: 1797842845
webhook-signature: v1,<base64 signature>
Authorization: Bearer <token>
```

```json
{
  "onboardingId": "01a297c8-bcb9-74b7-ad10-98d03fb8a871",
  "customerId": "01a297c8-bd39-73ca-af67-9d849935adcf",
  "externalId": "crm-4712",
  "data": {
    "email": "jan.kowalski@example.com",
    "firstName": "Jan",
    "dateOfBirth": "1990-04-12"
  }
}
```

The ids differ on every run. `externalId` is `null` when the onboarding started without one, and `Authorization` is present only when you set `authorizationHeader`. `Idempotency-Key` is `<onboardingId>:<step name>`. Redirects are not followed.

The request is signed. It carries `webhook-id` (the `Idempotency-Key` followed by `:` and the SHA-256 of the body, so it changes when the step sends corrected data), `webhook-timestamp` and `webhook-signature`, made with your organisation's signing secret. [Verifying notifications](./verifying-notifications.md) shows how to check them and to refuse an old request.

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

The operator sees the failure in the activity log as `customer_data.delivery_failed`, with the step, the connector, the reason (`timeout`, `network`, `status` or `signing`) and, for `status`, the response status. It never carries a field value, the URL, the bucket or key, or your response. An acknowledged delivery leaves a `customer_data.delivered` row and a record with its time.

## Write a file instead

To hand the data over as a file, bind `object_storage_customer_data` and choose the format in the binding's `config`. `format` is required, `json` or `csv`; a workflow without it does not load. A `csv` file starts with the columns `onboardingId`, `customerId` and `externalId`, so a `csv` binding may not map a field under one of those names.

```json
{
  "name": "send_customer",
  "type": "send-customer-data",
  "config": {
    "connector": {
      "id": "object_storage_customer_data",
      "config": { "format": "csv" },
      "fieldMapping": { "name": "fullName", "note": "note" }
    }
  },
  "edges": { "success": "approved" }
}
```

The bucket is a connector setting, so an operator sets it in the Connectors tab without a new workflow version:

| Setting  | Required | Meaning                                                                                                                                                 |
| -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bucket` | yes      | Bucket name, 3 to 63 characters: lowercase letters, digits, `.` and `-`, with no `..`, `.-` or `-.`, and not an IP address.                             |
| `prefix` | no       | Folder for the files: segments of letters, digits, `.`, `_` and `-` joined by `/`. No `.` or `..` segment, no leading `/`. One trailing `/` is ignored. |

In the bucket that holds the engine's uploaded documents, `prefix` is required and its first folder may not be `onboardings`. A missing or invalid setting answers `503 CONNECTOR_NOT_CONFIGURED` on the submit.

The engine writes with its own storage endpoint and credentials, so the operator must grant those credentials write access to the bucket, and grant your system read access to the bucket or prefix. Without write access the submit answers `502 CUSTOMER_DATA_DELIVERY_FAILED` with reason `status` and the storage's HTTP status. A bucket that does not exist fails the same way.

### The file name

The file is `<prefix>/<customerId>/<onboardingId>-<step name>.<json|csv>`, or starts at `<customerId>/` when there is no prefix. For example, with prefix `out/bank`, customer `cu-1`, onboarding `ob-1` and step `send_data`, the key is `out/bank/cu-1/ob-1-send_data.json`. The name has no timestamp: when the step is submitted again, or a workflow loops back through it, the new file replaces the old one.

### The JSON file

`Content-Type` is `application/json`. The file holds the envelope an endpoint would receive, with `externalId` `null` when the onboarding has none:

```json
{
  "onboardingId": "ob-1",
  "customerId": "cu-1",
  "externalId": null,
  "data": { "firstName": "Ada", "age": 36 }
}
```

The engine writes it on one line.

### The CSV file

`Content-Type` is `text/csv; charset=utf-8`. The file is RFC 4180 in UTF-8 without a byte-order mark, with CRLF line ends: a header row and one data row. The columns are `onboardingId`, `customerId` and `externalId`, then the keys of `fieldMapping` in their order:

```text
onboardingId,customerId,externalId,b,a
ob-1,cu-1,ext-1,x,y
```

- An empty value (`null`) is an empty cell, a boolean is `true` or `false`, and an object or array is its JSON text.
- A cell holding a comma, a quote or a line break is quoted, with each quote doubled.
- **Strip one leading `'` when you read a value.** A text cell that starts with `=`, `+`, `-`, `@`, a tab, a carriage return or `'` gets a `'` in front, so a spreadsheet shows text instead of running a formula. A value `=a,b` is written `"'=a,b"`, a phone number `+48123` is written `'+48123`, and `'t Hart` is written `''t Hart`. Removing one leading `'` from any cell that has one always gives back the original value. Numbers are never changed: `-5` is written `-5`. This applies to the three id columns too.

### What the engine does not do

The engine does not encrypt the file or delete it. Turn on encryption at rest in the bucket's own settings, and set its lifecycle rules, because `essentials` drops the onboarding's data and documents but never the delivered file. A failed write stops the onboarding on the step, exactly as for an endpoint: see [When delivery fails](#when-delivery-fails).

## Keep the data in the Conductor

To keep the data on the customer instead of sending it anywhere, bind `conductor_customer_data`. It has no settings and nothing to host: the step's `fieldMapping` names the collected fields and the keys the customer keeps them under. A `send-customer-data` step accepts `fieldMapping` only; its schema rejects `optionalFieldMapping`.

```json
{
  "name": "keep",
  "type": "send-customer-data",
  "config": {
    "connector": {
      "id": "conductor_customer_data",
      "fieldMapping": {
        "name": "fullName",
        "city": "city",
        "note": "note"
      }
    },
    "localRecord": "essentials"
  },
  "edges": { "success": "approved" }
}
```

The step follows the same rules as any send: it comes after `create-customer` (or a `requires-existing` customer), and the client submits it with `{}`.

Later steps and later onboardings of the same customer update the record, they do not add a second one, merged key by key:

- A key the step maps overwrites the stored value. A key it does not map stays as it was.
- Every mapped field must be answered. A mapped field missing from the collected data fails the step, so map only required fields. A value of `null` is written.
- When two onboardings of one customer write the same key, the one that commits last wins.
- Map values, not files. A `file` field keeps only the uploaded document's reference, never the file, and with `localRecord: essentials` the document itself is erased when the onboarding finishes, so the kept reference leads nowhere.

Kept data is not part of the onboarding's collected data, so `localRecord: essentials` drops that data and leaves the kept data in place. In the example, `fullName`, `city` and `note` are gone from the onboarding once it finishes, and `name`, `city` and `note` stay on the customer.

An operator sees it on the customer's details page, in a **Kept data** section above the collected data: a label and value per key, and the date it last changed. The section is hidden while nothing is kept. Reading it is recorded in the audit log like the collected data, without the values. The Conductor stores it encrypted.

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
- [Verifying notifications](./verifying-notifications.md) checks that a delivery came from the Conductor.
- [Announcing a new customer](./announcing-a-new-customer.md) sends only the ids, with an `http-call` step.
