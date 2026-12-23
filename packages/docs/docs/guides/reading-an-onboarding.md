---
id: reading-an-onboarding
title: Reading an onboarding
sidebar_label: Reading an onboarding
description: Read what an onboarding collected, its documents and the provider's verdict from your backend, with the organization API key. Read the result, fetch its documents, and read the identity provider's own detail. Plain GET requests, made after the state-changed webhook.
---

→ When your `onboarding.state_changed` webhook reports that an onboarding has finished, call `GET /v1/onboardings/{id}/result` from your backend with your organization API key. It answers with the status, the steps taken, the submitted data, the documents and the provider's verdict. Fetch each document with `GET /v1/onboardings/{id}/documents/{documentId}`. To see what the identity provider holds about the person, read its verification detail (see below). Every read is recorded in the activity log under the key's label.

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

## Read the provider's verification detail

`GET /v1/onboardings/{id}/verification-detail` answers what the identity provider holds about the person: identity fields, identity documents, the list of document images and any screening hits, in the provider's own form. The engine reads it from the provider on each call and keeps none of it, so the answer is current and is never cached. It works after the engine dropped its local record, because only a pointer to the provider's check is kept.

```bash
$ curl -i http://localhost:3000/v1/onboardings/01a279ec-082e-70de-9954-78fb258f56b1/verification-detail \
    -H 'x-api-key: <organisation API key>'
HTTP/1.1 200 OK
Cache-Control: no-store
Content-Type: application/json; charset=utf-8
```

```json
{
  "connectorId": "sumsub_kyc",
  "readAt": "2026-12-18T08:53:06.069Z",
  "applicant": {
    "id": "65f0c0ffee0000000000a001",
    "info": {
      "firstName": "Zofia",
      "lastName": "Kowalczyk-Fixture",
      "dob": "1990-04-12",
      "country": "POL",
      "nationality": "POL",
      "gender": "F",
      "idDocs": [
        {
          "idDocType": "PASSPORT",
          "country": "POL",
          "number": "ZZ9990001",
          "firstName": "Zofia",
          "lastName": "Kowalczyk-Fixture",
          "dob": "1990-04-12",
          "issuedDate": "2022-01-10",
          "validUntil": "2032-01-09"
        }
      ]
    }
  },
  "images": [
    {
      "id": "1234567890",
      "idDocDef": { "idDocType": "PASSPORT", "idDocSubType": "FRONT_SIDE", "country": "POL" },
      "fileMetadata": { "fileName": "passport-front.png", "fileType": "png" },
      "addedDate": "2026-12-01 09:30:00",
      "deactivated": false
    }
  ],
  "screeningHits": [{ "name": "Fixture Screening Hit", "listType": "PEP" }]
}
```

The example comes from the committed end-to-end test `consumer-verification-detail.e2e-spec.ts`, run against the real engine with a fake Sumsub. The values are fixtures, and `readAt` is the time of the read.

`applicant`, `images` and `screeningHits` are passed on exactly as the provider answers, so their fields are the provider's and are documented by the provider, not by the engine. `connectorId` tells you which provider's form you are reading. A common form across providers is not offered yet.

| Field           | Meaning                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectorId`   | The connector that ran the check. It names the provider, and so the form of the three fields below.                                                                                                     |
| `readAt`        | When the engine read the provider.                                                                                                                                                                      |
| `applicant`     | The provider's record of the person, identity fields and documents included. For `sumsub_kyc` it is Sumsub's applicant (`GET /resources/applicants/{applicantId}/one`); the verified data is in `info`. |
| `images`        | The provider's description of each current image, as metadata only. For `sumsub_kyc` they are Sumsub's applicant resources that are not deactivated, and `id` is the `imageId` to fetch one by.         |
| `screeningHits` | The provider's screening hits. For `sumsub_kyc`, the `hits` of Sumsub's AML case. Empty when there are none.                                                                                            |

Only the Sumsub connector supports this read today. A check opened by another connector answers `404 VERIFICATION_DETAIL_NOT_FOUND`.

The check on a company is not available yet. It waits for the company-verification connector (Story 10.2).

### Fetch an image

Take an image's id from `images` (for `sumsub_kyc`, its `id`) and request it with the same key:

```bash
$ curl -i http://localhost:3000/v1/onboardings/01a279ec-082e-70de-9954-78fb258f56b1/verification-detail/images/1234567890 \
    -H 'x-api-key: <organisation API key>' -o passport-front.png
HTTP/1.1 200 OK
Cache-Control: no-store
X-Content-Type-Options: nosniff
Content-Disposition: attachment; filename="1234567890"
Content-Type: image/png
```

The body is the image, not JSON, with the content type the provider reports. The engine streams it from the provider on each call and keeps no copy, so store the file on your side if you need it later. An `imageId` is 1 to 64 letters, digits, `_` or `-`; anything else answers `404`.

### When the provider detail is refused

| Answer                              | Cause                                                                                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401 API_KEY_REQUIRED`              | The key is missing, unknown or revoked.                                                                                                                                 |
| `404 ONBOARDING_NOT_FOUND`          | The onboarding does not exist, or belongs to another organization. Detail route only.                                                                                   |
| `404 VERIFICATION_DETAIL_NOT_FOUND` | No provider check was opened for the onboarding, or its connector cannot read detail back. Detail route only.                                                           |
| `404 VERIFICATION_IMAGE_NOT_FOUND`  | Every image miss: the onboarding is unknown or another organization's, no provider check, an unsupported connector, a malformed id, or no such image. Image route only. |
| `503 CONNECTOR_NOT_CONFIGURED`      | The provider connector has no credentials. Tell your operator.                                                                                                          |
| `500 SUMSUB_UNAVAILABLE`            | The provider failed, timed out or could not be reached. Nothing is served from a copy, so retry later.                                                                  |

Each read, including one the provider then fails, writes an `onboarding.verification_detail_read` or `onboarding.verification_image_read` row in the activity log under the key's label before the provider is called. The row holds the onboarding id, and the image id on an image read, never a value from the detail. A request refused for the key, the onboarding, a missing reference or a malformed image id writes no read row. A connector that cannot read detail answers its `404` after its row. If the row cannot be written, the provider is not called and nothing is returned.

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
- The [API reference](/api) describes every route.
