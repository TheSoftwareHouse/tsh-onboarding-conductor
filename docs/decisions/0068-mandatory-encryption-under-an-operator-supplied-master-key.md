# 0068. Encryption is mandatory, under a master key the operator supplies and can rotate

- **Status:** Proposed
- **Date:** 2026-12-10
- **Tags:** encryption, security, onboardings, audit, key-rotation, configuration
- **Supersedes:** 0024, 0026
- **Superseded by:** —

## Decision

Application-level encryption is always on. An engine without a master key does not start, in any
mode and under any `NODE_ENV`, and once it starts every column in scope below is encrypted.
Nobody can switch this off.

**Which columns are encrypted.** The cipher and envelope stay as they are: AES-256-GCM, and an
envelope `{ __tsh_enc, k, d }` written into the column's existing `jsonb` by the column transformer.
The transformer covers these columns:

| Column                                                      | Holds                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `onboardings.context`                                       | Everything a person submits during an onboarding. This is the customer data today, because no other table stores it |
| `audit_log.before`, `audit_log.after`, `audit_log.metadata` | Audit payloads. `metadata` is open-ended per action and can name a person                                           |

Any column added later that holds a customer's or a business's personal data uses the same
transformer. This applies to the tables that open pull requests are adding, including the
businesses and the customer-data deliveries tables.

**Which columns stay in plain form.** Each of these stays readable in a dump for the reason given:

| Column                                                                                               | Why it stays plain                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connector_applicant_references.applicantId`                                                         | Looked up by equality behind a unique index. Excluded by the product owner on 2026-11-19                                                                                          |
| `customers.external_id`, `onboardings.customer_external_id`                                          | Looked up by equality (record 0061). They hold the consumer's own identifier, not personal data. This exclusion is proposed in this record and was not named by the product owner |
| `connectors.settings`                                                                                | Connector credentials belong to Story 4.4, which gets its own record                                                                                                              |
| The bytes of uploaded documents                                                                      | Story 4.7, which gets its own record                                                                                                                                              |
| `onboardings.scores`, `onboardings.pending_connector`, `client_webhook_outbox.payload`               | Hold numbers, ids and status snapshots, and no personal data                                                                                                                      |
| Actor columns (`audit_log.actor_id`, `*.created_by`, `*.updated_by`) and the admin users' own tables | Identify the operator's staff, not the customer. Out of this story's scope                                                                                                        |

**The master key reaches the engine through a key-provider port.** `ENCRYPTION_KEY` stays a
key-encryption key: 32 bytes, base64. It wraps the data keys in `encryption_keys` and never
encrypts a row itself. The engine reads it through a port that only wraps and unwraps, and never
hands out the key's bytes. The local key from configuration is the first adapter. AWS KMS is the
second (Story 4.8), and it cannot export a key, which is why the port has this shape. The local
stack and `.env.dist` ship a development key. An engine with `NODE_ENV=production` refuses to start
with that published key.

**The engine provisions its own key.** At start, under an advisory lock, the engine creates the
first data key if `encryption_keys` has no unretired row, and activates it at once. No process
serves traffic before it has loaded a ring that holds an active key, so no process can miss it. The
partial unique index `uq_encryption_keys_active` keeps concurrent starts down to one key.

**Data stored before the upgrade is encrypted in the background.** The sweep keeps its encrypting
direction and loses its decrypting one. It finds plaintext rows in every column in scope and seals
them under the active key, a batch at a time, through the entity. Nobody has to switch anything on.

**The master key can be rotated.** The operator restarts the engine with the new key in
`ENCRYPTION_KEY` and the old key in `ENCRYPTION_KEY_PREVIOUS`. The second variable's name is
proposed here. Each row of `encryption_keys` records a fingerprint of the master key that wrapped
it. At start the engine re-wraps every row whose fingerprint names the old key, including retired
rows, because stored data can still name them. Once no row names the old key, the operator removes
`ENCRYPTION_KEY_PREVIOUS`. An engine that finds a row it cannot unwrap with any key it holds does
not start, and it says which fingerprint is missing. Rotation touches the key table only. No data
row is rewritten.

**What survives from 0024–0026:**

- the envelope and the key id it carries
- timed activation, and at most one active key at a time
- lazy data-key rotation and the rotation schedule stored on the key
- the operator's re-encryption request (`POST /v1/admin/encryption/reencryption`, through
  `encryption_keys.reencrypt_requested_at`)
- retention of superseded data keys

**What goes away:**

- the panel's on/off switch (`PATCH /v1/admin/encryption`) and its page control
- the sweep's decrypting direction
- `UnconfiguredEncryptionService` and the boot path that runs without a key

Out of scope: searching customers by encrypted fields. It is planned for later and will need
deterministic encryption or a blind index, under a record of its own.

## Context

Story 4.3 asks that a copy of the database on its own reveals no personal data, and that the master
key comes from the integrator's own infrastructure. Records 0024–0026 fall short of that in five
ways:

- encryption is optional and switched on from the panel
- it covers only `onboardings.context`
- a key is required at start only once encryption has been on
- the first data key exists only after an operator asks for one
- the master key cannot be rotated

On 2026-11-19 the product owner set the direction this record writes down:

- encryption is mandatory
- the key is required in every mode, and the local stack ships a development key
- the engine creates the first key and encrypts what is already stored
- master-key rotation re-wraps the data keys, with the old key supplied alongside the new one
- the key is read through a port, and KMS is its second adapter
- customer data, onboarding context and audit payloads are in scope

The design choices that direction left open are named as proposals above: the
`ENCRYPTION_KEY_PREVIOUS` variable, the fingerprint column, refusing the development key in
production, and plain external ids.

## Alternatives

| Option                                                     | Why not                                                                                                                                                               |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep encryption optional (0024)                            | Story 4.3 and its second criterion require a key in every deployment. A deployment that never switched encryption on would leave a dump fully readable                |
| Require the key only under `NODE_ENV=production`           | The product owner chose every mode, so local and CI stacks run the same code path as production. A development key costs nothing                                      |
| Wait for an operator to create the first key               | An upgraded deployment would stay plaintext until someone acted. The third criterion requires it to happen without anyone switching anything on                       |
| Rotate the master key by re-encrypting every data row      | The data keys are what the master key protects. Re-wrapping a handful of rows reaches the same end as rewriting every onboarding                                      |
| Re-wrap only the active data key on rotation               | Rows written under superseded keys would become unreadable under the new key, and the fourth criterion would fail for them                                            |
| Find which master key wrapped a row by trying to unwrap it | Works, because GCM fails cleanly. But it cannot tell the operator which key is missing, and it cannot count how much is left to re-wrap                               |
| Hold the key in AWS KMS now                                | Story 4.8. The port takes KMS as a second adapter without touching this design                                                                                        |
| Encrypt `applicantId` and external ids deterministically   | They need equality lookups. Deterministic encryption weakens the cipher and needs its own key scheme, so it belongs with the later work on searching encrypted fields |
| Encrypt the audit payloads in a separate table or store    | The column transformer already does this for `onboardings.context`, and no query looks inside these columns                                                           |

## Consequences

**Every deployment must hold `ENCRYPTION_KEY` from the upgrade on.** An upgrade without it fails at
start, and the error names the variable. Losing the key makes every encrypted row unrecoverable.
There is no escrow, as before.

**The first start after the upgrade does background work.** The sweep encrypts every stored
onboarding and audit row. Until it finishes, a dump still shows the rows it has not reached. The
panel's progress counts plaintext rows still waiting, and it reaches zero.

**A database dump without the key reveals no customer data, but it is not empty of identifiers.**
`applicantId`, external ids, staff identifiers and connector settings stay readable, the last
until Story 4.4 ships. The fifth criterion ("no personal data or credentials are readable") holds
in full only once Stories 4.4 and 4.7 have shipped.

**Master-key rotation does not reach backups.** A backup taken before the rotation still opens
with the old master key, so the old key must be kept as long as those backups are.

**Audit rows become writable by the sweep.** Today nothing rewrites a row of `audit_log`.
Encrypting rows that were stored before the upgrade means updating them in place. The hash-chain
columns are null today, so no chain breaks. A tamper-evident log built later has to hash the stored
envelope or the decrypted payload, and must say which.

**The panel loses the switch but keeps its encryption page.** The page shows progress, the key
history, the rotation schedule and the re-encryption request. The OpenAPI document loses
`PATCH /v1/admin/encryption`, which is a breaking change for any client that calls it.

**The sweep's progress count is a full scan.** While the sweep has work, progress is a full `count(*)` over `onboardings` and `audit_log` on every working tick and on every uncached `GET /v1/admin/encryption`, so the first sweep after an upgrade costs time that grows with the square of the table size. That is acceptable while no installation holds a large `audit_log`.

**A worker must start after the API has migrated.** `MODE=worker-only` runs no migrations. Compose enforces the order with `engine-worker` depending on `engine: service_healthy`; a worker started first fails with Postgres's "column kek_fingerprint does not exist".

**A stale ring can write plain JSON.** A process whose cached ring resolves no active key, for example during a stale ring window, writes plain JSON, and the sweep encrypts those rows later. Boot always provisions a key, so this is a transient window and not a way to switch encryption off.

Reversing this record is expensive. Making encryption optional again would bring back the
decrypting sweep and the keyless boot path. Data encrypted in the meantime would stay readable,
because every envelope names its key.
