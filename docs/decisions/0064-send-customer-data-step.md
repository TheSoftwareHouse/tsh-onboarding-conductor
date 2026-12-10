# 0064. Customer data delivery: a connector type, a step that sends, and a record of each delivery

- **Status:** Proposed
- **Date:** 2026-12-09
- **Tags:** customers, connectors, persistence, audit
- **Supersedes:** —
- **Superseded by:** —

## Decision

A workflow sends a customer's collected data to the client's own system with a
`send-customer-data` step. The step binds one connector of a new capability,
`customer_data_delivery`. The first adapter, `http_customer_data`, posts the data to an
endpoint the operator sets in the panel. The engine records every acknowledged delivery and
makes every failed one visible to the operator. Whether the local record is kept after a send
(Story 3.3) is out of scope here.

1. **A capability, not a provider.**
   - `customer_data_delivery` is added to `CONNECTOR_TYPES` in `@tsh/ddl-schema`.
   - Every adapter of this type (HTTP now, file and the Conductor's own store in Stories 3.5
     and 3.6) receives the same input:
     - the mapped `payload`;
     - `execution.onboardingId`, `customerId` and `customerExternalId`.
   - Every adapter answers in the same way: `accepted()` when the destination acknowledged, or a
     thrown `CustomerDataDeliveryFailedException` when it did not.
   - The engine's behaviour (points 4 and 5) is keyed on the connector **type**, never on the
     step type, so a step type still never needs an engine change
     (`packages/shared/ddl-schema/CLAUDE.md`).
2. **The `send-customer-data` step type.**
   - Category `integrate`.
   - Connector slot `{ types: ['customer_data_delivery'], defaultId: 'http_customer_data' }`.
   - An explicit, non-empty `fieldMapping` from payload key to collected field. The existing
     rules apply: the source field is in a dominating predecessor with `persist: true`.
   - The usual failure policy (`errorHandler`, `retry`, `fallback`). One `success` port.
   - It collects nothing, so the client submits it with `{}`, like `http-call`.
   - Mapping every collected field at once is Story 7.2.
3. **No customer, no send.**
   - A workflow fails to load when a connector of type `customer_data_delivery` sits on a step
     that runs before a customer exists. It loads only when one of these holds:
     - the root `customer` declares `requires-existing`;
     - the declared `create-customer` step dominates the sending step.
   - At runtime the adapter refuses a `null` `customerId` as a programming error.
4. **The endpoint lives in the connector settings.**
   - `http_customer_data` declares `settingsSchema` fields:
     - `url`: required;
     - `authorizationHeader`: secret, optional, sent verbatim as `Authorization`.
   - It reads them through `ConnectorSettingsService.resolve(this)`.
   - The URL must be absolute http(s) with no credentials and no fragment, and https in
     production. Plain http to any host is allowed outside production, so a stack in Docker can
     reach a test receiver on the host. The client-webhook rule of loopback-only http is not
     reused.
   - A missing setting, or a URL that breaks these rules, is answered as not configured: the
     existing `503 ConnectorNotConfiguredException`, as for SendGrid.
   - A misconfiguration writes no `customer_data.delivery_failed` row. The operator sees
     `connector.failure_propagated` and the connector's own settings page. The reason is a
     setting, not a delivery.
   - The request is a JSON `POST` of
     `{ onboardingId, customerId, externalId, data: { <payload key>: <value> } }`.
   - It carries an `Idempotency-Key: <onboardingId>:<stepName>` header.
   - The timeout is `HTTP_CONNECTOR_TIMEOUT_MS`, and redirects are not followed.
   - Only a `2xx` is an acknowledgement.
5. **A failure stops the onboarding and says why.**
   - These are delivery failures: a timeout, a network error, and a `3xx`, `4xx` or `5xx`.
   - Each throws `CustomerDataDeliveryFailedException`: `502`, code
     `CUSTOMER_DATA_DELIVERY_FAILED`. It carries a reason (`timeout`, `network` or `status`)
     and, for `status`, the HTTP status code.
   - The error handler, retry and fallback run as for any connector (ADR 0007). When the
     failure propagates:
     - the submit transaction rolls back and the onboarding stays on the step, awaiting a
       resubmit;
     - the client receives the `502` and its code, never a `500`;
     - the engine writes a `customer_data.delivery_failed` audit row in its own transaction,
       with metadata `{ reason, status?, stepName, connectorId }`. That row survives the
       rollback, and the panel's activity log shows it as a failure, because its action ends in
       `_failed`.
   - The existing `connector.failure_propagated` row is still written beside it. Neither row
     carries a field value or an error message.
6. **An acknowledgement is recorded in the submit transaction.**
   - When an adapter of this type returns `accepted`, the executor reports the delivery on its
     result: `{ connectorName, connectorId, deliveredAt }`.
   - `OnboardingsService` then writes, in the same transaction as the step's transition:
     - one row in a new table, `customer_data_deliveries`, with these columns: `id`,
       `onboarding_id`, `customer_id`, `organization_id`, `step_name`, `connector_id`,
       `connector_name` and `delivered_at`;
     - one `customer_data.delivered` audit row against the onboarding.
   - The table belongs to `CustomersModule`. Its foreign keys follow ADR 0027: `RESTRICT` to
     `onboardings`, `customers` and `auth.organization`.
   - Story 3.3 reads this table to decide whether a record may be dropped.

## Context

- Story 3.2 (Epic 3, Critical) asks for a step that sends a customer's collected data to an
  endpoint the client chooses, so that the client's system becomes where the data lives. The
  product owner set the shape: one connector for sending customer data; adapters that define
  destination, format and mapping; HTTP first (2026-11-06, 2026-11-07). Its acceptance criteria:
  - the mapped data, the customer ID and the external ID reach the endpoint;
  - a failed delivery does not let the onboarding continue as if it were delivered, and the
    operator can see why;
  - an acknowledged delivery is recorded with its time.
- The `http-call` step with `http_request` can already post `{{execution.customerId}}`
  (`packages/engine/docs/http-request-connector.md`, "Announcing a new customer"). It does not
  meet the story:
  - it is a `custom` capability that the file and internal-store adapters cannot join;
  - its secrets come from the environment;
  - a failure reaches the client as a `500`, and the audit keeps only the error class name;
  - a success leaves no trace, because `accepted()` metadata is discarded.
- The step must run inside the client's submit, because there is no auto-advance. The HTTP
  call therefore runs inside the submit transaction, as every connector does today.

## Alternatives

| Option                                                                                                 | Why not                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse `http-call` and `http_request` with an extra "record delivery" flag                              | Ties delivery to one `custom` adapter; Stories 3.5 and 3.6 could not share the contract, and the product owner asked for one connector with interchangeable adapters          |
| The endpoint URL in the step config, secrets from `HTTP_CONNECTOR_SECRETS`                             | Not editable by the operator in the panel; secrets in the environment rather than encrypted settings                                                                          |
| Engine behaviour keyed on the `send-customer-data` step type (the `createsCustomer` publish precedent) | A step type must never need an engine change; keying on the connector type gives Stories 3.5 and 3.6 recording for free                                                       |
| Park the onboarding in a new "delivery failed" state with a retry action in the panel                  | A new lifecycle state, route and UI for a case that the client's resubmit already covers; can be added later without changing this contract                                   |
| Record the delivery only as an audit row                                                               | Story 3.3 would have to query the audit log to decide whether a record may be dropped                                                                                         |
| A new message-bearing audit column, or colouring `connector.failure_*` rows                            | The audit keeps no messages (`audit-log-contract.md`), and the panel deliberately leaves connector failure rows uncoloured; a dedicated `_failed` action needs neither change |

## Consequences

- **Duplicates are possible, so the client must store the data under its key and replace it.**
  A timeout after the endpoint stored the data, a retry, or a `2xx` followed by a failed commit
  can deliver the same data twice. The `Idempotency-Key` header names the onboarding and step, so
  it is also the same when a workflow loops back through the step and sends corrected data. The
  guide therefore tells the client to upsert on the key, replacing what it holds, rather than to
  ignore a repeat.
- A later slot of the same step that rejects or answers `invalid` still carries the earlier
  deliveries, so they are recorded with the rejection or terminal invalid state. A delivery
  connector followed, in the same step, by a connector that parks is sent but not
  recorded: the park applies no transition, so no `customer_data_deliveries` row is written.
  `send-customer-data` has one slot and is unaffected; a `connector-call` step that mixes both
  should put delivery in its own step.
- A client's slow endpoint holds the submit transaction for up to the connector timeout (and
  retries within the 20-second budget), as for every connector.
- Outbound requests are not signed. Story 4.11 signs outbound notifications, and this adapter
  will follow it.
- Collected data leaves the Conductor only through the URL an operator configured. No SSRF guard
  against private addresses exists for any outbound call; that is a separate decision.
- The submit route gains the `502 CUSTOMER_DATA_DELIVERY_FAILED` response, and the OpenAPI
  document is regenerated.
- A BFF or front end must treat a `502` on this step as "try again". The documentation site's
  guide says so.
