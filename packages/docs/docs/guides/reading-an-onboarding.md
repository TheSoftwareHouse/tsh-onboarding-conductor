---
id: reading-an-onboarding
title: Reading an onboarding
sidebar_label: Reading an onboarding
description: Read what an onboarding collected, its documents and the provider's verdict from your backend, with the organization API key. Two GET requests, fetched after the state-changed webhook.
---

→ When your `onboarding.state_changed` webhook reports that an onboarding has finished, call `GET /v1/onboardings/{id}/result` from your backend with your organization API key. It answers with the status, the steps taken, the submitted data, the documents and the provider's verdict. Fetch each document with `GET /v1/onboardings/{id}/documents/{documentId}`. Every read is recorded in the activity log under the key's label.

The webhook carries the status, not the data. Read the result once the status is terminal, or at any time to see where a customer stands.

## Read the result

```bash
$ curl -i http://localhost:3000/v1/onboardings/01a279ec-082e-70de-9954-78fb258f56b1/result \
    -H 'x-api-key: <organisation API key>'
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
```

```json
{
  "onboardingId": "01a279ec-082e-70de-9954-78fb258f56b1",
  "workflowId": "consumer-onboarding-result-e2e",
  "workflowVersion": 1,
  "status": "approved",
  "currentStep": null,
  "createdAt": "2026-12-15T13:37:21.454Z",
  "updatedAt": "2026-12-15T13:37:21.802Z",
  "completedAt": "2026-12-15T13:37:21.812Z",
  "customerId": null,
  "businessId": null,
  "rejectionReason": null,
  "localRecordDropped": false,
  "localRecordDroppedAt": null,
  "steps": {
    "items": [
      {
        "id": "01a279ec-0837-717d-94ab-e3393e836076",
        "occurredAt": "2026-12-15T13:37:21.463Z",
        "status": "awaiting_user",
        "fromStep": null,
        "appliedStep": null,
        "enteredStep": "collect_name",
        "trigger": null,
        "current": false
      },
      {
        "id": "01a279ec-0999-742b-874c-cce0b0866b46",
        "occurredAt": "2026-12-15T13:37:21.817Z",
        "status": "approved",
        "fromStep": "verdict",
        "appliedStep": "verdict",
        "enteredStep": "finish",
        "trigger": null,
        "current": true
      }
    ],
    "truncated": false
  },
  "data": {
    "fields": [
      { "key": "fullName", "label": "Full name", "value": "Ada Lovelace" },
      {
        "key": "passportDocument",
        "label": "Passport document",
        "value": "01a279ec-08b3-77af-b68e-188110945f49"
      },
      { "key": "kycOutcome", "label": "Kyc outcome", "value": "retry" },
      {
        "key": "kycReasonCodes",
        "label": "Kyc reason codes",
        "value": ["BLURRY_DOCUMENT", "LOW_LIGHT"]
      }
    ],
    "otherData": null
  },
  "documents": [
    {
      "documentId": "01a279ec-08b3-77af-b68e-188110945f49",
      "stepName": "upload_document",
      "fieldName": "passportDocument",
      "contentType": "image/png",
      "sizeBytes": 70,
      "completedAt": "2026-12-15T13:37:21.700Z"
    }
  ],
  "verdict": {
    "outcome": "retry",
    "reasonCodes": ["BLURRY_DOCUMENT", "LOW_LIGHT"],
    "customerMessage": "Please send a sharper photo of your passport."
  }
}
```

The example comes from the committed end-to-end test `consumer-onboarding-result.e2e-spec.ts`, run against the real engine. The ids and timestamps differ on every run, and `steps.items` and `data.fields` are shortened here: a real answer lists every step and every submitted field.

| Field                      | Meaning                                                                                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`, `currentStep`    | Where the onboarding stands. `currentStep` is `null` once it is terminal.                                                                                         |
| `customerId`, `businessId` | The customer or business the onboarding created, or `null`.                                                                                                       |
| `rejectionReason`          | Why the onboarding was rejected, or `null`.                                                                                                                       |
| `steps.items`              | The steps it went through, oldest first. `current` marks the one it stands on. `truncated` is `true` when the chain starts in the middle.                         |
| `data.fields`              | Each submitted field the workflow declares, in step order, with its key, a readable `label` and its `value` as stored.                                            |
| `data.otherData`           | Submitted keys the workflow does not declare, or `null`.                                                                                                          |
| `documents`                | The documents you can fetch, oldest first. A field that holds a document carries its `documentId` as the value.                                                   |
| `verdict`                  | The provider's `outcome`, with its `reasonCodes` and a `customerMessage` meant for the customer on `refused` and `retry` only. `null` when no check reported one. |
| `localRecordDropped`       | `true` when the engine dropped its local record after sending the data on. See below.                                                                             |

## After the local record was dropped

A `send-customer-data` step with `localRecord: "essentials"` drops the collected data and the documents once the onboarding finishes (see [Sending customer data](./sending-customer-data.md#keeping-or-dropping-the-data)). From then on the result carries the essentials only, and says so:

```json
{
  "status": "approved",
  "currentStep": null,
  "customerId": "01a279ec-0a1c-75e8-85c2-0c78786824a3",
  "localRecordDropped": true,
  "localRecordDroppedAt": "2026-12-15T13:37:22.177Z",
  "steps": { "items": ["…"], "truncated": false },
  "data": null,
  "documents": [],
  "verdict": null
}
```

The snippet omits the fields that do not change. `data` and `verdict` are `null` and `documents` is empty, so read what you need before the data is sent on, or take it from your own system, which acknowledged it.

## Fetch a document

Take a `documentId` from `documents` and request it with the same key:

```bash
$ curl -i http://localhost:3000/v1/onboardings/01a279ec-082e-70de-9954-78fb258f56b1/documents/01a279ec-08b3-77af-b68e-188110945f49 \
    -H 'x-api-key: <organisation API key>' -o passport.png
HTTP/1.1 200 OK
Cache-Control: no-store
Content-Type: image/png
Content-Disposition: attachment; filename="01a279ec-08b3-77af-b68e-188110945f49"
X-Content-Type-Options: nosniff
Content-Length: 70
```

The body is the uploaded file, not JSON. The content type is the one the engine verified when the upload completed. The engine serves the bytes itself and gives no download URL, so store the file on your side if you need it later.

## When a read is refused

| Answer                     | Cause                                                                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `401 API_KEY_REQUIRED`     | The key is missing, blank, unknown, revoked or disabled. All five answer the same way.                                                       |
| `404 ONBOARDING_NOT_FOUND` | The onboarding does not exist, or belongs to another organization. The two are indistinguishable. Result route only.                         |
| `404 DOCUMENT_NOT_FOUND`   | The document does not exist, is not on that onboarding, or the onboarding is not yours or its local record was dropped. Document route only. |

```json
{ "code": "API_KEY_REQUIRED", "message": "A valid organization API key is required." }
```

```json
{ "code": "ONBOARDING_NOT_FOUND", "message": "ONBOARDING_NOT_FOUND" }
```

```json
{ "code": "DOCUMENT_NOT_FOUND", "message": "DOCUMENT_NOT_FOUND" }
```

Keep the key on your backend. A browser cannot send the `x-api-key` header, and the answer holds personal data. See [Authentication](/api/authentication).

## Every read is audited

Each successful read writes an activity-log row before any data leaves the engine: `onboarding.result_read` for the result and `onboarding.document_read` for a document, with the document's id. The row names the key's label and organization, never the key itself or any submitted value. A refused read writes no read row; it is recorded as a rejected request, without the key's label. If the row cannot be written, the read fails and returns nothing.

## Where to go next

- [Sending customer data](./sending-customer-data.md) explains when the local record is dropped.
- The [API reference](/api) describes both routes.
