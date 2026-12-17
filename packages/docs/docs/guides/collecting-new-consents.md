---
id: collecting-new-consents
title: Collecting new consents
sidebar_label: Collecting new consents
description: After you publish a new agreement version, ask an existing customer to accept it with a workflow that only collects the acceptance.
---

→ Publishing a new agreement version does not contact anyone. To get an existing customer's acceptance, start a consent-only workflow for that customer. The customer's record keeps every version they accepted.

## The workflow

Declare `"customer": { "mode": "requires-existing" }` at the root, bind the agreement to a step, and allow only `true` in the acceptance field:

```json
{
  "id": "reconsent-terms",
  "version": 1,
  "initial": "accept",
  "customer": { "mode": "requires-existing" },
  "webhook": { "notify": { "path": "notify" } },
  "agreements": [{ "key": "terms", "step": "accept", "acceptedWhen": "acceptedTerms" }],
  "steps": [
    {
      "name": "accept",
      "type": "form",
      "config": {
        "fields": {
          "acceptedTerms": {
            "type": "boolean",
            "required": true,
            "validation": { "oneOf": [true] }
          }
        }
      },
      "edges": { "success": "finish" }
    },
    { "name": "finish", "type": "terminal", "config": { "outcome": "approved" } }
  ]
}
```

Without `oneOf: [true]`, a customer who submits `false` still reaches `approved`, and no acceptance is recorded.

The run asks for the version that is current when it starts. If you publish another version before the customer submits, the run still records the one it started with, and the customer needs another run for the newer one.

## Run it for a customer

Start the workflow with the customer's ID:

```bash
$ curl -X POST localhost:3000/v1/onboardings \
    -H 'x-api-key: <organisation API key>' \
    -H 'Content-Type: application/json' \
    -d '{"workflowId":"reconsent-terms","customerId":"<customer id>"}'
```

A start without `customerId` is refused:

```json
{ "code": "CUSTOMER_ID_REQUIRED", "message": "CUSTOMER_ID_REQUIRED" }
```

Submitting `{"acceptedTerms": false}` answers `400 INVALID_STEP_DATA`, and the onboarding stays on `accept`. Submitting `{"acceptedTerms": true}` completes it:

```json
{ "appliedStep": "accept", "status": "approved", "currentStep": null, "rejectionReason": null }
```

Your notify endpoint then receives the usual `onboarding.state_changed` event with status `approved`.

## What the customer's record shows

`GET /v1/admin/customers/{id}/agreements` lists every version the customer accepted, newest first. Each entry names the onboarding it was accepted in:

```json
{
  "items": [
    {
      "key": "terms",
      "type": "terms_and_conditions",
      "version": 2,
      "acceptedAt": "2026-12-09T09:44:27.866Z",
      "onboardingId": "01a25a30-a790-73fd-9586-81e723f21866"
    },
    {
      "key": "terms",
      "type": "terms_and_conditions",
      "version": 1,
      "acceptedAt": "2026-12-09T09:44:27.677Z",
      "onboardingId": "01a25a30-a6cd-71af-b6c3-352a05d59d54"
    }
  ]
}
```

## Where to go next

- The [API reference](/api) describes the start, submit and customer routes.
