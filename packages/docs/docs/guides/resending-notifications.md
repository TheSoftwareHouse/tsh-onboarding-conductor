---
id: resending-notifications
title: Resending notifications
sidebar_label: Resending notifications
description: List the notifications the Conductor gave up delivering and send them again, with your organisation API key or in the admin panel. A resend is one signed attempt with the same event ID.
---

→ When the Conductor cannot deliver a notification after five attempts, it stops and keeps the notification on a list. Read that list with `GET /v1/notifications/undelivered`, and send a notification again with `POST /v1/notifications/undelivered/{eventId}/resend`. Both calls take your organisation API key. An admin can do the same in the admin panel, and can resend every notification at once.

## When a notification is undelivered

A notification is undelivered when its fifth attempt fails, or when an attempt is abandoned half-way and cannot be retried. The Conductor makes no further automatic attempt. The notification stays on the list until a resend succeeds. A notification that was delivered never appears on it.

## List undelivered notifications

Call the list from your backend with your organisation API key:

```bash
$ curl -i http://localhost:3000/v1/notifications/undelivered \
    -H 'x-api-key: <organisation API key>'
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
```

```json
{
  "items": [
    {
      "eventId": "01a3d3a0-1111-7aaa-8bbb-000000000001",
      "type": "onboarding.state_changed",
      "record": {
        "type": "onboarding",
        "id": "01a3d3a0-0001-7aaa-8bbb-0000000000a1"
      },
      "lastAttemptedAt": "2026-12-21T09:01:12.624Z",
      "attempts": 5
    },
    {
      "eventId": "01a3d3a0-2222-7aaa-8bbb-000000000002",
      "type": "onboarding.state_changed",
      "record": {
        "type": "onboarding",
        "id": "01a3d3a0-0002-7aaa-8bbb-0000000000a2"
      },
      "lastAttemptedAt": "2026-12-21T08:41:12.624Z",
      "attempts": 5
    }
  ],
  "meta": {
    "pagination": { "page": 1, "limit": 20, "total": 2, "totalPages": 1 }
  }
}
```

The newest last attempt comes first. Page through the list with the `page` and `limit` query parameters.

| Field             | Holds                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `eventId`         | The notification's event ID. It is the `webhook-id` of every delivery attempt.           |
| `type`            | The event type, today always `onboarding.state_changed`.                                 |
| `record`          | What the notification is about: `type` is `onboarding`, and `id` is the onboarding's id. |
| `lastAttemptedAt` | When the latest attempt started.                                                         |
| `attempts`        | How many attempts have been made. A resend adds one.                                     |

The list never carries the notification's body or your endpoint's address.

## Resend a notification

Send one notification again by its `eventId`:

```bash
$ curl -i -X POST \
    http://localhost:3000/v1/notifications/undelivered/01a3d3a0-1111-7aaa-8bbb-000000000001/resend \
    -H 'x-api-key: <organisation API key>'
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
```

```json
{
  "eventId": "01a3d3a0-1111-7aaa-8bbb-000000000001",
  "delivered": true,
  "lastAttemptedAt": "2026-12-21T09:21:19.660Z"
}
```

The request makes one attempt and waits for your endpoint's answer. The attempt is the notification as it was first built, posted to the same address, with the same `webhook-id`, a fresh `webhook-timestamp` and a new signature. [Verifying notifications](./verifying-notifications.md) shows how to check it.

`delivered` tells you how the attempt went:

- `true`: your endpoint answered `2xx`. The notification leaves the list.
- `false`: your endpoint answered anything else or did not answer, or the Conductor could not sign the notification and sent nothing. The request itself still succeeds, so the status is `200`:

```json
{
  "eventId": "01a3d3a0-1111-7aaa-8bbb-000000000001",
  "delivered": false,
  "lastAttemptedAt": "2026-12-21T09:21:15.672Z"
}
```

After `delivered: false` the notification stays on the list with the new `lastAttemptedAt` and one more attempt. The Conductor does not try it again by itself. Fix the cause, then resend.

A notification that is not on the list answers `404`:

```json
{
  "code": "UNDELIVERED_NOTIFICATION_NOT_FOUND",
  "message": "UNDELIVERED_NOTIFICATION_NOT_FOUND"
}
```

That covers an unknown event ID, one that belongs to another organisation, one already delivered, and one being sent at that moment. A call with a missing or revoked key answers `401`, as on every other route that takes the key.

## Drop duplicates by event ID

Your endpoint may receive a notification it already handled, for example when it processed the first attempt but answered too late. A resend carries the same event ID, so store the `webhook-id` values you have processed and skip a repeat. The same applies to the automatic retries.

## Resend in the admin panel

An organisation admin opens **Undelivered notifications** in the admin panel. The page lists the same notifications, with their onboarding linked. **Resend** on a row sends that notification again and shows whether it was delivered. **Resend all** asks for confirmation, sends up to the 100 most recent notifications on the list, and reports "N of M delivered". With more than 100 on the list, run it again for the rest. The page then lists only the notifications that failed again. A manager does not see the page.

Each resend, from the API or the panel, is written to the activity log with the API key's label or the operator who asked.

## Where to go next

- [Verifying notifications](./verifying-notifications.md) checks the signature of every attempt, including a resend.
- [Errors](../api/errors) lists the error codes the routes answer with.
