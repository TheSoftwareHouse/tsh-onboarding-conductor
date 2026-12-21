---
id: announcing-a-new-customer
title: Announcing a new customer
sidebar_label: Announcing a new customer
description: Tell your own endpoint that an onboarding created a customer, with the customer ID in the body. One signed http-call step after create-customer.
---

→ To tell your own endpoint that a customer exists, add an `http-call` step after the `create-customer` step, with `"sign": true` so your endpoint can verify that the Conductor sent it. Its request body can carry the customer ID, the onboarding ID and the external ID. A committed end-to-end test runs this workflow, and the body below is the one it captured.

## The workflow fragment

```json
{ "name": "register", "type": "create-customer", "edges": { "success": "announce_customer" } },
{
  "name": "announce_customer",
  "type": "http-call",
  "config": {
    "connector": { "name": "customer_created_notification" },
    "request": {
      "method": "POST",
      "url": "{{secrets.e2eConsumer.baseUrl}}/customers",
      "sign": true,
      "body": {
        "customerId": "{{execution.customerId}}",
        "onboardingId": "{{execution.onboardingId}}",
        "customerExternalId": "{{execution.customerExternalId}}"
      }
    }
  },
  "edges": { "success": "approved" }
}
```

`e2eConsumer` is a key of the `HTTP_CONNECTOR_SECRETS` map, which holds the endpoint's `baseUrl`. `packages/engine/docs/http-request-connector.md` lists every request key and placeholder.

## What your endpoint receives

One `POST /customers`, with this body (the ids differ on every run):

```json
{
  "customerId": "01a2408b-9159-759c-8f61-0b16e4bb0098",
  "onboardingId": "01a2408b-90f8-7642-929a-ee9cd223e070",
  "customerExternalId": "e2e-7b0ffddd-with"
}
```

When the onboarding started without a `customerExternalId`, the same call carries `"customerExternalId": null`.

Because the step sets `"sign": true`, the request also carries `webhook-id`, `webhook-timestamp` and `webhook-signature`, signed with your organisation's signing secret. `webhook-id` is `<onboardingId>:announce_customer:<SHA-256 of the body>`: it stays the same if the call is retried, and changes when the step sends other data. [Verifying notifications](./verifying-notifications.md) shows how to check the signature and refuse an old request. Without `"sign": true` the request carries no signature.

## The front end must submit the step

The call fires when the client submits the `http-call` step, not when it submits `create-customer`. Neither step has fields, so each is submitted with an empty body:

```bash
$ curl -X POST localhost:3000/v1/onboardings/{id}/submit \
    -H 'x-api-key: <organisation API key>' \
    -H 'Content-Type: application/json' -d '{}'
```

After the `create-customer` submit the customer exists, but nothing has been sent yet. A front end or BFF that stops there never announces the customer.

## Rules to follow

- **Write the external ID as a whole value.** `"customerExternalId": "{{execution.customerExternalId}}"` sends `null` when there is none. Embedded in text, such as `"id-{{execution.customerExternalId}}"`, a missing value fails the call.
- **Keep the call on its own step after `create-customer`.** A connector on the step that creates the customer sees `customerId: null`, because the customer is created only after that step is accepted.
- **One endpoint per step.** Your endpoint distributes the notification further, for example to a back-office channel. Alternatively, chain several `http-call` steps.
- **Sign only a call to your own back end.** A third party that received a signed request could forward it to your back end, where it would pass verification. A step that signs may not set the `webhook-*` headers itself.
- **Do not use `notify`.** That step type sends an e-mail or SMS to the person. Its delivery adapters read only the payload keys the step maps, so `execution.*` placeholders do not apply to it.
- **The webhook does not carry the customer.** The `onboarding.state_changed` payload is unchanged by this pattern and holds no customer ID.

## Where to go next

- Run the example yourself: `JEST_E2E_SPEC=customer-created-notification.e2e-spec.ts pnpm test:e2e` from the repository root, with Docker running.
- The [API reference](/api) describes the start and submit routes.
