# 0075. Consumer reads of an onboarding with the API key

- **Status:** Proposed
- **Date:** 2026-12-15
- **Tags:** security, api, onboardings, audit, documents
- **Supersedes:** —
- **Superseded by:** —

## Decision

An organisation's back end reads an onboarding of its own with the API key through two new consumer routes: `GET /v1/onboardings/:id/result` answers its status, steps, submitted data, documents and verdict, and `GET /v1/onboardings/:id/documents/:documentId` returns one document's bytes. Both read and audit under the key's label. This extends [0074](0074-consumer-routes-require-the-organisation-api-key.md)'s five consumer routes to seven, and amends its consequence that consumer calls are anonymous in the audit log: for these two reads the actor is the key.

1. **Two sub-paths (D1).** Both routes carry `@ConsumerRoute()` and the `Onboarding flow` tag. The admin read keeps `GET /v1/onboardings/:id`, and no admin route moves.
2. **A foreign or unknown onboarding is a `404` (D2).** The scoping is 0074 D6. `/result` answers `404 ONBOARDING_NOT_FOUND`. The document route answers one new `404 DOCUMENT_NOT_FOUND` for every miss:
   - an unknown or foreign onboarding;
   - an onboarding whose local record was dropped (`localRecordDroppedAt` set);
   - an unknown document, or a document of another onboarding;
   - a document that is not `completed`, is erased, or has no final object.

   The drop check stands on its own: when erasing an object fails, the drop writes `customer_data.document_erase_failed` and leaves `erasedAt` null, so the bytes still exist and must not be served.

3. **After a drop, only the essentials (D3).** With `localRecordDroppedAt` set, the result carries `localRecordDropped: true`, `data: null`, `verdict: null` and `documents: []`. The status, the steps, `rejectionReason`, the ids and the dates stay. The verdict lives only in the context the drop empties (0069), so it is not recovered from elsewhere.
4. **The verdict is the KYC callback contract (D4).** It is read from the context keys `kycOutcome`, `kycReasonCodes` and `kycCustomerMessage` and is `null` when the context has no `kycOutcome`. `rejectionReason`, the column, is a sibling field. Reasons are read only for `refused` and `retry` (`KYC_OUTCOMES_WITH_REASONS`): a `verified` or `human_review` callback writes the outcome alone, and the context merge keeps an earlier attempt's reasons beside it. A `refused` callback that gives no reasons after a `retry` still shows the retry's; clearing the fields when a callback is applied belongs to the KYC kernel, not to this read.
5. **Steps reuse the admin transitions projection (D5).** The items and the `truncated` flag are those of `GET /:id/transitions`, capped at 100.
6. **Submitted data reuses 0062's projection (D6).** Declared persisted fields in step order, and `otherData` for the rest. The rule moves from `CustomersService` into `onboardings/domain/collected-data-fields.ts`, so the customer page, the export and this read share it.
7. **Audited and fail-closed (D7).** The row is written in the read's transaction, before anything is projected, as in 0062. The actions are `onboarding.result_read` and `onboarding.document_read`, resource `onboarding` with the onboarding id. A result read writes a row every time, after a drop too. A document read writes its row and commits it before the object store is touched, so no byte is read without a row.
8. **A new audit actor type `api_key` (D8).** `actor_id` is the key id. Metadata is `{ apiKeyName, organizationId }`, plus `documentId` on a document read, and never a field value. With auth off there is no key and the actor is `anonymous` / `unknown`. Revoking deletes the key row (0073), so the label is copied at read time; the id alone could not be resolved later.
9. **The verified key carries its label (D9).** `ConsumerApiKey` gains `name: string | null`, mapped from the plugin's `key.name`, and a `@ConsumerKey()` parameter decorator hands the key to the handler. `ApiFailureAuditFilter` is unchanged, so a refused call stays `anonymous`.
10. **The document is returned as bytes (D10).** A `StreamableFile` over the buffer `ObjectStoragePort.readObject` returns, bounded by the verified size and checked against the verified ETag. It carries the verified content type (the requested one if none was verified), `Content-Disposition: attachment; filename="<documentId>"`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. No file name is stored, so the document id names the download.
11. **The list holds what the document route can return (D11).** Documents are `completed` and not erased, ordered by `createdAt`, each `{ documentId, stepName, fieldName, contentType, sizeBytes, completedAt }`.
12. **The reused earlier check stays open (D12).** Story 4.9's criterion that an answer references a check reused from an earlier onboarding waits for Story 2.9, which is not built. No placeholder field is added.

A finished onboarding reads as status `approved`, not "completed".

## Context

Story 4.9 asks that an integrator, holding only the API key, can read what the Conductor knows about an onboarding of its organisation, including after the outbound webhook reported the result. No consumer route returned more than the next step's descriptor (`GET /:id/state`). The collected data was readable through an admin route that needs an operator session (0062), and a document was readable only by a connector.

0074 left the audit actor of a consumer call open: it added no actor type for a key. A read of submitted data and of a document must name who read it (Story 8.2), so this record adds one.

The route layout was decided with the user on 2026-12-15, as was the choice to return only the essentials after a drop.

## Alternatives

| Option                                                              | Why not                                                                                                    |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Make `GET /v1/onboardings/:id` serve both audiences                 | It moves an admin route behind a different guard and breaks its callers                                    |
| `403` for another organisation's onboarding                         | It confirms the id exists elsewhere; 0074 D6 answers `404`                                                 |
| Distinct codes for each reason a document cannot be served          | They tell a caller more than its key entitles it to; one code per route, as the upload routes do           |
| Serve a document of a dropped onboarding whose object delete failed | The record was meant to be gone; the failed delete is the engine's fault, not a reason to serve the bytes  |
| Recover the verdict from the audit metadata after a drop            | Decided with the user: after a drop the answer is the essentials only                                      |
| A presigned GET URL                                                 | It hands out bytes the engine cannot audit or later decrypt (Story 4.7); `readObject` is the seam for that |
| Audit after the response is built, and ignore a failure             | A failed audit write would leave a read nobody can trace (0062)                                            |
| Record the key id only                                              | Revoking deletes the key (0073), so a later reader could not tell which key read                           |
| A second copy of the field projection                               | The customer page, the export and this read would drift apart                                              |

## Consequences

- An integrator reads an onboarding's outcome, its data and its documents from its own back end, with the key alone, and every read is traceable to the key's label, the onboarding and the time.
- A failure of the audit table stops these reads. That is intended: no read goes untraced.
- Audit rows gain actor type `api_key`. The admin panel labels it "API key". A refused consumer call is still `anonymous`.
- A key holder can read the personal data its organisation collected, and every document of its onboardings, until an admin revokes the key. That is the reason for the audit row.
- Storage failures on the document route (an ETag mismatch, an empty body, an S3 error or the 5 s timeout) surface as the framework's `500`, because `readObject` throws plain errors and none is mapped. The OpenAPI lists no `500` for the route.
- `readObject` buffers the whole file, so large documents are bounded by memory. Streaming them is a later concern.
- Uploads are not encrypted until Story 4.7. When they are, `readObject` decrypts and this route needs no change.
- Audit metadata carries the organisation id. A dedicated `organization_id` audit column waits for Story 8.4.
- Reversing this means removing the two handlers and the two actions. Audit rows already written stay.
