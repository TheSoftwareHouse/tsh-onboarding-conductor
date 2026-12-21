---
id: verifying-notifications
title: Verifying notifications
sidebar_label: Verifying notifications
description: Check that a webhook or a customer-data delivery came from the Conductor, with the Standard Webhooks signature headers and your organisation's signing secret, and refuse an old delivery.
---

→ To trust a delivery, verify its `webhook-signature` header with your organisation's signing secret before you act on the body, and refuse a delivery whose `webhook-timestamp` is more than five minutes old. An admin reveals the secret in the admin panel under Admin → API keys.

## What is signed

The Conductor signs three kinds of request, in the [Standard Webhooks](https://www.standardwebhooks.com) format:

- the `onboarding.state_changed` notifications it posts to your `CLIENT_WEBHOOK_BASE_URL`;
- the post of the `http_customer_data` connector, described in [Sending customer data](./sending-customer-data.md);
- an `http-call` step whose request sets `"sign": true`, such as the one in [Announcing a new customer](./announcing-a-new-customer.md).

Every attempt is signed, including each retry. An `http-call` step without `"sign": true` and the calls to identity providers are not signed. Set `"sign": true` only on a call to your own back end: a third party that received a signed request could forward it to you, and it would pass verification.

Each signed request carries three headers:

| Header              | Holds                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook-id`        | The message id. For a notification it is the event's `id`, the same on every retry. For a customer-data post it is the `Idempotency-Key` followed by `:<SHA-256 of the body>`, and for a signed `http-call` step `<onboardingId>:<stepName>:<SHA-256 of the body>`: a retry keeps it and a request with other data gets a new one. Use it to drop a delivery you already handled. |
| `webhook-timestamp` | When this attempt was signed, in seconds since 1970. A retry carries a new one.                                                                                                                                                                                                                                                                                                   |
| `webhook-signature` | `v1,` and the base64 signature. During a rotation, two of these separated by a space.                                                                                                                                                                                                                                                                                             |

A notification, as the engine sent it in a live run:

```http
POST /notify
Content-Type: application/json
X-Webhook-Event-Id: 01a2893b-f9ad-74cd-9e40-8e9f596edfbe
webhook-id: 01a2893b-f9ad-74cd-9e40-8e9f596edfbe
webhook-timestamp: 1797598738
webhook-signature: v1,<base64 signature>
```

```json
{
  "event": {
    "id": "01a2893b-f9ad-74cd-9e40-8e9f596edfbe",
    "type": "onboarding.state_changed",
    "occurredAt": "2026-12-18T12:58:58.861Z"
  },
  "version": 1,
  "onboarding": {
    "id": "01a2893b-f997-74f5-9df8-ea2506eb6909",
    "status": "awaiting_manual_review",
    "workflowId": "manual-review",
    "completedAt": null,
    "currentStep": "awaiting_manual_review",
    "workflowVersion": 1
  }
}
```

The signature covers the exact bytes of the body, so verify the raw body, not a parsed and re-serialised copy. `X-Webhook-Event-Id` is still sent, so a receiver that ignores signatures keeps working.

## Get the secret

Your organisation has one signing secret, created by the engine. An admin reveals it in the admin panel: open Admin → API keys, find the **Signing secret** section and select **Reveal**. It starts with `whsec_`. A manager does not see the section. Each reveal is written to the activity log, without the value.

Store the secret next to your other credentials on the system that receives the deliveries, and never in a front end.

## Verify a delivery

Use an official [Standard Webhooks library](https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries); there is one for most languages. In Node:

```js
import express from 'express';
import { Webhook } from 'standardwebhooks';

const app = express();
const webhook = new Webhook(process.env.CONDUCTOR_SIGNING_SECRET); // whsec_...

// express.raw keeps the body exactly as received; the signature covers those bytes.
app.post('/conductor/notifications', express.raw({ type: 'application/json' }), (req, res) => {
  const rawBody = req.body.toString('utf8');

  try {
    webhook.verify(rawBody, {
      'webhook-id': req.get('webhook-id'),
      'webhook-timestamp': req.get('webhook-timestamp'),
      'webhook-signature': req.get('webhook-signature'),
    });
  } catch (error) {
    // Not from the Conductor, or too old: answer 400 and do nothing with the body.
    res.status(400).end();
    return;
  }

  const event = JSON.parse(rawBody);
  // Store the event, then answer 2xx.
  res.status(204).end();
});
```

`verify` throws when the signature does not match the body and the secret, and when the timestamp is outside five minutes. Parse the body only after `verify` has passed.

Answer any `2xx` once you have verified and stored the delivery. Anything else makes the Conductor retry the notification.

### Without a library

Check the signature yourself in four steps:

1. Build the signed content: `<webhook-id>.<webhook-timestamp>.<raw body>`.
2. Remove the `whsec_` prefix from the secret and base64-decode the rest. These bytes are the key.
3. Compute HMAC-SHA256 of the signed content with that key, and base64-encode the result.
4. Compare it, in constant time, with each `v1,` value in `webhook-signature` (split on spaces). Accept the delivery if one matches.

## Refuse an old delivery

Refuse a delivery whose `webhook-timestamp` is more than five minutes away from your clock, so that a copy of an old request cannot be replayed. The Standard Webhooks libraries do this inside `verify`, and the example above already refuses it:

```text
WebhookVerificationError: Message timestamp too old
```

If you verify by hand, add the check yourself: parse `webhook-timestamp` as a number of seconds and refuse the delivery when it differs from the current time by more than 300 seconds.

Each retry is signed again with a new timestamp, so a delivery that succeeds on a late attempt still passes. Keep your server's clock synchronised. To handle a retried delivery once, store the `webhook-id` values you have processed and skip a repeat. A repeated customer-data `webhook-id` carries the same body, so skipping it is safe; corrected data from a workflow that loops back through the step arrives under a new `webhook-id` but the same `Idempotency-Key`, so replace what you hold under that key, as [Sending customer data](./sending-customer-data.md#store-the-data-under-its-idempotency-key) describes.

## Rotating the secret

An admin rotates the secret in the same section: select **Rotate** and confirm. The Conductor creates a new secret and keeps the previous one valid for 24 hours. During that time every delivery carries two signatures, the new secret's first:

```http
webhook-signature: v1,<signature made with the new secret> v1,<signature made with the previous secret>
```

A receiver using the library accepts a delivery when either signature matches, so you can switch to the new secret at any point in the window without dropping a delivery. The panel shows "Previous secret still valid until …" while the window is open. After that, only the new secret signs.

The length of the window is the engine setting `SIGNING_SECRET_ROTATION_WINDOW_HOURS`: 24 by default, from 1 to 720. Rotating again while a window is open drops the oldest secret, so deliveries signed with it stop verifying.

## Where to go next

- [Sending customer data](./sending-customer-data.md) and [Announcing a new customer](./announcing-a-new-customer.md) describe the other signed deliveries.
- [Resending notifications](./resending-notifications.md) sends a notification again after the Conductor gave up delivering it.
- [Authentication](../api/authentication) lists who authenticates to the engine and how.
- [Configuration](./configuration.md) lists the engine settings, including the rotation window.
