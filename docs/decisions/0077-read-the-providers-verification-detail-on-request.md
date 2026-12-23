# 0077. Read the provider's verification detail on request

- **Status:** Proposed
- **Date:** 2026-12-18
- **Tags:** security, api, onboardings, kyc, connectors, audit, persistence
- **Supersedes:** —
- **Superseded by:** —

## Decision

An organisation's back end reads the provider's current verification detail of a person in one of its onboardings with the API key, and the Conductor stores none of it. Two new consumer routes answer from the provider at call time: `GET /v1/onboardings/:id/verification-detail` (identity fields, documents, image metadata, screening hits, in the provider's own form) and `GET /v1/onboardings/:id/verification-detail/images/:imageId` (one image's bytes). Sumsub implements the read; Veriff follows later. This extends [0075](0075-consumer-reads-of-an-onboarding-with-the-api-key.md)'s two consumer reads to four.

1. **A reference column survives the drop (D1).** `onboardings.verification_reference` is a nullable jsonb `{ connectorId, providerReference }`. `OnboardingsService` writes it in the same save that stores a park carrying a `providerReference`, and a later park overwrites it. No transition, no `releasePark` and no [0069](0069-local-record-per-send-step.md) drop clears it. It never appears in a response, in line with [0039](0039-parked-onboarding-lifecycle.md). Migration `0021` adds the column and copies the reference of every onboarding parked at the deploy from its `pending_connector`; an onboarding whose park was released before the deploy has no reference left to copy, so its detail cannot be read and answers `404 VERIFICATION_DETAIL_NOT_FOUND`. The drop removes data the Conductor holds, and this column holds none: it is the pointer that lets the integrator fetch the evidence from the provider instead. Whether erasure (Stories 4.5 and 4.12) clears it is decided there.
2. **The column is not encrypted (D2).** It holds an adapter id and the provider's opaque applicant id, and no applicant data. That is the reason [0068](0068-mandatory-encryption-under-an-operator-supplied-master-key.md) gives for leaving `onboardings.pending_connector` in plaintext, and it applies here unchanged.
3. **The capability sits on the connector port (D3).** `ConnectorAdapter` gains two optional methods, `readVerificationDetail` and `readVerificationImage`, over the types in `connectors/ports/verification-detail.ts`; the port stays flat and keyed by id, per [0037](0037-kyc-connector-kernel-and-providers.md). `KycProvider` gains the same two as optional methods. `KycConnector` resolves its settings, so a missing credential is `503 CONNECTOR_NOT_CONFIGURED`, and throws an internal `VerificationDetailUnsupportedError` when the provider lacks the method.
4. **The detail is in the provider's own form (D4).** `VerificationDetail` names three parts, `applicant`, `images` and `screeningHits`, and nothing inside them: each is the provider's JSON passed through unchanged, and `connectorId` says whose form it is, as Story 4.10's seventh criterion asks. For Sumsub, `applicant` is the whole applicant from `GET /resources/applicants/{id}/one`, `images` are the items of its resource list that are not deactivated (the set the image route serves, keyed by their `id`), and `screeningHits` are its AML case's `hits`. A common form across providers is Story 6.18, still an open product question, so the engine does not choose one here.
5. **Two routes, one `404` each (D5).** Both carry `@ConsumerRoute()` and the `Onboarding flow` tag.
   - The detail route answers `404 ONBOARDING_NOT_FOUND` for an unknown or foreign onboarding, and `404 VERIFICATION_DETAIL_NOT_FOUND` when there is no reference or the connector cannot read detail (Veriff, an unregistered adapter).
   - The image route answers one `404 VERIFICATION_IMAGE_NOT_FOUND` for every miss: an unknown or foreign onboarding, no reference, an unsupported connector, or an image the applicant's own resource list does not name. `:imageId` must match `^[A-Za-z0-9_-]{1,64}$`; anything else is that `404`.
   - The engine does not trust Sumsub to scope an image to the applicant: connector credentials are global to every organization and image ids are numeric, so Sumsub's URL alone would let one organization walk another's images. `SumsubKycProvider.readVerificationImage` first lists the applicant's resources and reads the image only when its id is a listed, non-deactivated one, the same set the detail's `images` names.
   - The image is returned as bytes with the provider's `Content-Type`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment; filename="<imageId>"`.
6. **A provider outage reuses `SUMSUB_UNAVAILABLE` (D6).** A non-2xx other than a missing image, a network error or a timeout answers the existing `500 SUMSUB_UNAVAILABLE`, whose status and code do not change. There is no cached copy to fall back to.
7. **Audited and fail-closed, before the provider is called (D7).** `VerificationDetailService` writes the row on its own short transaction after the ownership check and before the provider is touched, as in [0062](0062-customer-detail-reads.md) and 0075 D7. A failed audit write means no provider call and no data; a provider failure after the commit leaves the row, because the read was attempted.
   - The actions are `onboarding.verification_detail_read` and `onboarding.verification_image_read`, resource `onboarding` with the onboarding id.
   - The actor is the key as in 0075 D8: type `api_key`, `actor_id` the key id, metadata `{ apiKeyName, organizationId }` plus `imageId` on an image read. With auth off it is `anonymous` / `unknown`. No detail value enters the row.
   - A request refused for the key, the onboarding, a missing reference or a malformed image id writes no row. A connector that turns out not to serve detail (Veriff) answers its `404` after its row, because the support is only known once the connector is resolved.
   - `AuditService.logOnboardingRead` accepts the two new actions; there is no second method.
8. **The company check waits for Story 10.2 (D8).** Story 4.10's second criterion, the same read for a company, stays open: no connector or step checks a company today, and the KYB connector is Story 10.2. No placeholder route or field is added.

## Context

Story 4.10 asks that an integrator, holding only the API key, can read the provider's verification detail of a person without the Conductor keeping a copy. The detail is personal data the provider already holds. A copy in the Conductor would add a store to encrypt, erase and audit, and would go stale. Once a local record is dropped (0069) the Conductor holds nothing to answer from, so it must remember where the provider keeps the evidence.

The park already carries the provider's reference in `pending_connector`, but a transition replaces that record, so the reference does not outlive the park. D1 keeps it in a column of its own.

The scope was decided with the user on 2026-12-18: persist the reference pair, deliver the person detail only, Sumsub only, and a separate image route that streams live. A Conductor-defined response was chosen then too; review of the pull request on 2026-12-21 found that it contradicts Story 4.10's seventh criterion (the product owner's, 2026-12-16) and would answer Story 6.18's open question, so the user switched to the provider's own form (D4).

## Alternatives

| Option                                                      | Why not                                                                                                                                      |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Cache the detail in the Conductor                           | A second copy of personal data to encrypt, erase and keep fresh; the story forbids storing it                                                |
| Keep the reference only in `pending_connector`              | A transition replaces the record, so the reference is gone after the park                                                                    |
| Encrypt `verification_reference`                            | It holds no applicant data; 0068 leaves `pending_connector` in plaintext for the same reason                                                 |
| Map the detail onto Conductor-defined fields                | Story 4.10 asks for the provider's own form; it answers Story 6.18's open question in a public contract, and hides every field it leaves out |
| Return image bytes inside the detail response               | Large bodies in one JSON answer; a separate route streams one image and audits each read                                                     |
| A presigned provider URL for the image                      | The Conductor could not audit the read or keep the provider credential out of the integrator's hands                                         |
| Distinct `404` codes for each reason an image is not served | They tell a caller more than its key entitles it to; one code per route, as 0075 D2                                                          |
| Audit after the provider answers, and ignore a failure      | A failed audit write would leave a read nobody can trace                                                                                     |
| A placeholder company route until Story 10.2                | Nothing checks a company yet; a route with no behind-it connector is a contract nobody can test                                              |

## Consequences

- An integrator reads a person's verification detail and images from its own back end with the key alone. Every read is traceable to the key's label, the onboarding and the time, and the row holds no detail.
- A key holder can read personal data the provider holds about its organisation's applicants until an admin revokes the key. That is the reason for the audit row.
- A failure of the audit table stops these reads. That is intended: no read goes untraced.
- A provider outage fails the read with `500 SUMSUB_UNAVAILABLE`; nothing is served stale.
- `verification_reference` is not cleared by the 0069 drop or by any transition, so the Conductor keeps a pointer to a provider applicant after its own copy is gone. Stories 4.5 and 4.12 decide whether erasure clears it.
- Audit rows gain two actions, which the admin panel shows as the raw action string; there is no label map. The `api_key` actor type is unchanged.
- `verification_reference` is overwritten by any later park that carries a `providerReference`. A park by another connector, including Story 10.2's KYB step, repoints the column, so Story 10.2 must decide how a person's and a company's references coexist.
- An integrator reads each provider's fields from that provider's documentation and switches on `connectorId`; a change of provider changes the shape it reads, until Story 6.18 decides on a common form.
- Veriff connectors answer `VERIFICATION_DETAIL_NOT_FOUND` until they implement the two methods.
- An onboarding whose park was released before migration `0021` ran keeps no reference, so its detail answers `VERIFICATION_DETAIL_NOT_FOUND` for good. That data is not needed.
- Reversing this means removing the two handlers, the two actions and the column. Audit rows already written stay.
