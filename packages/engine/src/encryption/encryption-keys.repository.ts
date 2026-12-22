import { EntityManager, IsNull } from 'typeorm';
import { AuditLogEntity } from '../audit/entity/audit-log.entity';
import { CustomerEntity } from '../customers/entity/customer.entity';
import { isUniqueViolation } from '../database/unique-violation';
import type { EncryptionKeyRotationInterval } from './encryption-key-rotation';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { OrganizationSigningSecretEntity } from '../signing-secrets/entity/organization-signing-secret.entity';
import { EncryptionKeyEntity } from './entity/encryption-key.entity';

/**
 * What a caller supplies when storing a newly wrapped key; identity and timestamps are its own.
 * `createdBy` is the operator behind the request, or the engine's own actor id for the key boot
 * provisions. The column stays nullable only for rows inserted outside the API.
 */
export interface NewEncryptionKey {
  id: string;
  wrappedKey: string;
  /** Fingerprint of the master key that wrapped `wrappedKey`. */
  kekFingerprint: string;
  createdBy: string;
  activatedAt: Date;
  /** The automatic-rotation schedule this key takes over, or `null` for none. */
  rotationInterval: EncryptionKeyRotationInterval | null;
}

/**
 * Where every encrypted row should end up: on `activeKeyId`. `sourceKeyIds` are the keys this
 * process can decrypt and that rows must move *off*, so the sweep never claims a row whose stored
 * value it could not read. Empty in the steady state: rotation is lazy, so a row already carrying
 * an envelope is in an acceptable state whichever key it names, and only plaintext rows are swept.
 * Every key but the active one while an operator's re-encryption request stands (migration `0024`).
 */
export interface SweepTarget {
  readonly activeKeyId: string;
  readonly sourceKeyIds: readonly string[];
}

/**
 * One table whose encrypted columns the sweep moves. `markerColumns` are the database columns whose
 * `__tsh_enc` marker (and `k` key id) tells an envelope from plain JSON, one per encrypted column
 * that can be written on its own: a row is pending when ANY of them is plaintext or, during a
 * re-encryption, on a source key. A `NULL` column holds nothing to seal and is never pending.
 * The table's `idx_*_plaintext_*` partial indexes are built on them. `movedColumns` are the entity
 * properties re-written through `update` so each column's transformer re-seals them together; a
 * property that is not encrypted but would otherwise be restamped by `update` (`updatedAt`) is
 * named with its current value so it is left as it was.
 */
export interface SweepSource {
  readonly table: 'onboardings' | 'audit_log' | 'customers' | 'organization_signing_secrets';
  readonly markerColumns: readonly string[];
  readonly entity:
    | typeof OnboardingEntity
    | typeof AuditLogEntity
    | typeof CustomerEntity
    | typeof OrganizationSigningSecretEntity;
  readonly movedColumns: readonly string[];
}

/**
 * `document_expiry` is nullable and written independently of `context`: TypeORM's `save()` rewrites
 * only changed columns, so it can stay sealed under an older key while `context` moves to the
 * active one. A marker on `context` alone would never claim such a row during a re-encryption.
 */
export const ONBOARDINGS_SWEEP_SOURCE: SweepSource = {
  table: 'onboardings',
  markerColumns: ['context', 'document_expiry'],
  entity: OnboardingEntity,
  movedColumns: ['context', 'documentExpiry', 'updatedAt'],
};

/**
 * Both columns are nullable and mostly `NULL` (expiry unknown, nothing kept), and are written
 * independently of each other: a row holding neither is never pending and is not counted, and a
 * marker on one column alone would never claim a row whose other column is on an older key.
 */
export const CUSTOMERS_SWEEP_SOURCE: SweepSource = {
  table: 'customers',
  markerColumns: ['document_expiry', 'kept_data'],
  entity: CustomerEntity,
  movedColumns: ['documentExpiry', 'keptData'],
};

/**
 * `before` and `after` are nullable and sealed in the same write as `metadata`, which is not: the
 * marker on `metadata` stands for the whole row because every write goes through the entity.
 */
export const AUDIT_LOG_SWEEP_SOURCE: SweepSource = {
  table: 'audit_log',
  markerColumns: ['metadata'],
  entity: AuditLogEntity,
  movedColumns: ['before', 'after', 'metadata'],
};

/**
 * `previous_secret` is nullable and written independently of `secret` (a rotation moves one into
 * the other, an unrotated row holds none), so each has its own marker. `updatedAt` is named so the
 * sweep's `update` leaves it as it was.
 */
export const SIGNING_SECRETS_SWEEP_SOURCE: SweepSource = {
  table: 'organization_signing_secrets',
  markerColumns: ['secret', 'previous_secret'],
  entity: OrganizationSigningSecretEntity,
  movedColumns: ['secret', 'previousSecret', 'updatedAt'],
};

export const SWEEP_SOURCES: readonly SweepSource[] = [
  ONBOARDINGS_SWEEP_SOURCE,
  CUSTOMERS_SWEEP_SOURCE,
  AUDIT_LOG_SWEEP_SOURCE,
  SIGNING_SECRETS_SWEEP_SOURCE,
];

/** The partial unique index (migration `0024`) that admits at most one `deleted_at IS NULL` row. */
const ACTIVE_KEY_CONSTRAINT = 'uq_encryption_keys_active';

/**
 * Whether a failed write is the losing half of two transactions racing to claim the single
 * `deleted_at IS NULL` row — two replicas provisioning the first key at boot, or two operators
 * rotating, at the same instant. Boot treats the first as "already provisioned" and
 * `EncryptionAdminService` maps the second to a named 409, instead of letting either surface as an
 * unmapped 500.
 */
export function isActiveKeyConflict(error: unknown): boolean {
  return isUniqueViolation(error, ACTIVE_KEY_CONSTRAINT);
}

/**
 * Rows on a key a re-encryption must move off. Equality against a bound list rather than
 * `IS DISTINCT FROM <active>`: `= ANY` on the key expression is an index condition on onboardings
 * (`idx_onboardings_encryption_key`), and an envelope naming a key the ring does not hold is left
 * alone rather than claimed and failed on. `audit_log` has no key-id index, so there it is a scan;
 * a re-encryption is a rare operator action.
 */
const envelopedOnSourceKey = (marker: string, position: number): string =>
  `${marker} ? '__tsh_enc' AND ${marker} ->> 'k' = ANY($${position}::text[])`;

/**
 * Everything the sweep must move in the steady state: every value still stored as plain JSON,
 * served by the table's partial `idx_*_plaintext_*` indexes — empty, and therefore free to check,
 * once every row is encrypted. `NOT (NULL ? ...)` is `NULL`, so a `NULL` column never matches.
 */
const plaintext = (marker: string): string => `NOT (${marker} ? '__tsh_enc')`;

/** Any of the source's columns satisfies `condition`; a `NULL` column yields `NULL`, never a match. */
const anyColumn = (source: SweepSource, condition: (marker: string) => string): string =>
  source.markerColumns.map((marker) => `(${condition(marker)})`).join(' OR ');

/** Rows this process has already found it cannot move; see `EncryptionSweepService`. */
const notExcluded = (position: number): string => `NOT (id = ANY($${position}::uuid[]))`;

/**
 * The one row predicate both the steady-state probe and the claim run, so the probe can never
 * report work the claim would not find. Returns the bind parameters the predicate actually
 * references, in order — an unreferenced parameter is a bind error, not a harmless extra.
 */
function buildSweepPredicate(
  source: SweepSource,
  target: SweepTarget,
  excludedIds: readonly string[],
): [predicate: string, parameters: (readonly string[])[]] {
  // An operator asked for every row to move onto the active key, so both halves are in play and the
  // disjunction is worth its cost for the length of the run. With no sources — the steady state —
  // only plaintext rows are pending.
  if (target.sourceKeyIds.length > 0) {
    return [
      `(${anyColumn(source, plaintext)} OR ${anyColumn(source, (marker) => envelopedOnSourceKey(marker, 1))}) AND ${notExcluded(2)}`,
      [target.sourceKeyIds, excludedIds],
    ];
  }

  return [`(${anyColumn(source, plaintext)}) AND ${notExcluded(1)}`, [excludedIds]];
}

/**
 * The single id a `RETURNING id` update handed back, or `null` when it matched no row. Narrows
 * `UpdateResult.raw` (typed `any`) the same way `WebhookRepository.extractExpiredIds` does, rather
 * than asserting a shape onto it.
 */
function extractUpdatedKeyId(raw: unknown): string | null {
  if (!Array.isArray(raw)) {
    return null;
  }

  const id = (raw[0] as Record<string, unknown> | undefined)?.id;

  return typeof id === 'string' ? id : null;
}

/**
 * Moves `encryption_keys` rows in and out of Postgres, and runs the raw queries the sweep needs
 * over `onboardings` and `audit_log`. Holds no crypto knowledge — wrapping and unwrapping is
 * `EncryptionKeyRingService`'s job; this repository only ever sees already-wrapped material and
 * moves it as opaque text, exactly as `ConnectorsRepository` does for connector settings. Every
 * method takes the caller's `EntityManager`, so a change that soft-deletes one key and inserts
 * another stays inside one transaction.
 */
export class EncryptionKeysRepository {
  /**
   * Inserts a newly wrapped key. Key material is append-only — only `updateWrapping` rewrites a
   * `wrapped_key`, and never an `id` or a `created_at`; `updateRotationInterval` and `softDeleteActive` move
   * the two columns that describe what the *active* key is currently doing, and nothing else.
   */
  async insert(manager: EntityManager, key: NewEncryptionKey): Promise<void> {
    await manager.getRepository(EncryptionKeyEntity).insert({
      id: key.id,
      wrappedKey: key.wrappedKey,
      kekFingerprint: key.kekFingerprint,
      createdBy: key.createdBy,
      activatedAt: key.activatedAt,
      rotationInterval: key.rotationInterval,
    });
  }

  /**
   * Writes the automatic-rotation schedule onto the currently active (`deleted_at IS NULL`) row,
   * or `null` to stop rotating automatically. Never touches `created_at`, which is what the
   * schedule is measured from: changing the interval re-measures the active key's existing age
   * against it rather than starting a fresh countdown.
   *
   * Returns the id of the row it actually wrote, or `null` when there was none — encryption is
   * off, so a caller can tell "the schedule is set" from "there was no key to set it on" without a
   * second read. The id comes back from the `UPDATE` itself rather than from a `findActive` the
   * caller made first, because under READ COMMITTED a rotation committing between those two
   * statements moves `deleted_at IS NULL` to a different row: the write would land on the incoming
   * key while the caller still held the superseded one, and the audit row would name a key that
   * never carried this schedule. `RETURNING` closes that window without a lock, and without the
   * spurious refusal a `SELECT ... FOR UPDATE` would produce for the caller that loses the race.
   */
  async updateRotationInterval(
    manager: EntityManager,
    rotationInterval: EncryptionKeyRotationInterval | null,
  ): Promise<string | null> {
    const result = await manager
      .getRepository(EncryptionKeyEntity)
      .createQueryBuilder()
      .update(EncryptionKeyEntity)
      .set({ rotationInterval })
      .where({ deletedAt: IsNull() })
      .returning(['id'])
      .execute();

    return extractUpdatedKeyId(result.raw);
  }

  /**
   * The single row with `deleted_at IS NULL` — the key new writes use, or are about to use while
   * its `activated_at` has not arrived — or `null` before boot has provisioned one.
   */
  async findActive(manager: EntityManager): Promise<EncryptionKeyEntity | null> {
    return manager.getRepository(EncryptionKeyEntity).findOne({ where: { deletedAt: IsNull() } });
  }

  /** Every key ever created, most recent first — the full history the ring and the admin API both read. */
  async findAll(manager: EntityManager): Promise<EncryptionKeyEntity[]> {
    return manager.getRepository(EncryptionKeyEntity).find({ order: { createdAt: 'DESC' } });
  }

  /**
   * Serializes concurrent replicas' decision to write one `encryption.*` audit row for one key,
   * the same technique `ConnectorsRepository.lock` uses for a connector's settings: a
   * transaction-scoped advisory lock, released automatically by Postgres on commit or rollback,
   * keyed on `action` and `resourceId` together so a sweep's `*_started` and `*_completed` for the
   * same key never block each other. `EncryptionSweepService` takes this for the duration of a
   * single "has this already been recorded; if not, insert it" transaction, so two replicas racing
   * to be the one that records a given step can never both observe "not yet recorded".
   */
  async lockSweepAudit(manager: EntityManager, action: string, resourceId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${action}:${resourceId}`]);
  }

  /**
   * Serializes the scheduled rotations of every replica against each other, the same
   * transaction-scoped advisory lock `lockSweepAudit` uses. `EncryptionKeyRotationService` holds
   * this for the whole of "is the active key due; if so, replace it", so the replica that arrives
   * second reads the key the first one just created and finds it not due, rather than rotating a
   * second time or colliding with `uq_encryption_keys_active`. An operator's own rotation
   * deliberately does not take it: an explicit "rotate now" is never a duplicate of anything, and
   * the unique index still refuses a second simultaneous one.
   */
  async lockKeyRotation(manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      'encryption.scheduled_rotation',
    ]);
  }

  /**
   * Serializes the provisioning every process runs at boot — re-wrapping under a new master key,
   * stamping fingerprints, minting the first data key — the same transaction-scoped advisory lock
   * `lockKeyRotation` uses, so replicas starting together do each step once.
   */
  async lockKeyProvisioning(manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      'encryption.key_provisioning',
    ]);
  }

  /**
   * Replaces one row's wrapped material and the fingerprint of the master key that produced it.
   * The only method that rewrites a `wrapped_key`, and only ever to the same data key under a
   * different master key — the data key, its `id` and its `created_at` never change.
   */
  async updateWrapping(
    manager: EntityManager,
    id: string,
    wrappedKey: string,
    kekFingerprint: string,
  ): Promise<void> {
    await manager.getRepository(EncryptionKeyEntity).update({ id }, { wrappedKey, kekFingerprint });
  }

  /**
   * Soft-deletes the currently active (`deleted_at IS NULL`) row, if any, setting `deleted_at` to
   * `deletedAt` — a caller-supplied instant, not `now()`. `EncryptionAdminService` passes a future
   * instant here (the incoming key's `activatedAt` on a rotation; so the outgoing key keeps protecting live writes until every replica
   * has learned of the change. Returns how many rows it marked — `0` when the table is empty or
   * every row is already deleted — so a caller can tell a rotation that found nothing to
   * supersede from one that did. Never touches `wrapped_key`: the material a soft-deleted row
   * carries is retained for as long as any row may still name it, and after.
   */
  async softDeleteActive(manager: EntityManager, deletedAt: Date): Promise<number> {
    const result = await manager
      .getRepository(EncryptionKeyEntity)
      .update({ deletedAt: IsNull() }, { deletedAt });

    return result.affected ?? 0;
  }

  /**
   * Records an operator's request to move every stored onboarding onto the active key, or clears
   * one the sweep has satisfied. Scoped to `deleted_at IS NULL` so a request can never land on a
   * retired key, and idempotent, so replicas racing to clear the same drained request agree.
   */
  async setReencryptRequestedAt(manager: EntityManager, requestedAt: Date | null): Promise<number> {
    const result = await manager
      .getRepository(EncryptionKeyEntity)
      .update({ deletedAt: IsNull() }, { reencryptRequestedAt: requestedAt });

    return result.affected ?? 0;
  }

  /**
   * A cheap "is anything still pending in this table for this process" check, run on every idle
   * tick of the sweep. A single predicate over one partial index — plaintext rows going in —
   * so the `EXISTS` stops at the first match, or in the steady state at an empty index. A
   * re-encryption widens it with a disjunction for its duration only.
   */
  async hasPendingSweep(
    manager: EntityManager,
    source: SweepSource,
    target: SweepTarget,
    excludedIds: readonly string[],
  ): Promise<boolean> {
    const [predicate, parameters] = buildSweepPredicate(source, target, excludedIds);

    const [row] = await manager.query<{ exists: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM ${source.table} WHERE ${predicate}) AS "exists"`,
      parameters,
    );

    return row?.exists ?? false;
  }

  /**
   * The operator-facing progress, summed over every sweep source: `total` counts every row that
   * holds something to seal — every onboarding and audit row, but only a customer with a recorded
   * document expiry, so a customer with none is neither pending nor total — and `pending` the ones with a value still plain JSON, each row counted once however
   * many of its columns are outstanding. A row on a superseded key is not pending: rotation is
   * lazy, so it is already in an acceptable state and moves to the current key when it is next
   * written — unless `reencrypting`, when every row off the active key really is outstanding work.
   * Raw SQL rather than the entity's query builder, so this never runs a column transformer over
   * rows it only needs to count. Deliberately a full sequential scan: it counts against the
   * *target*, not against what this process can read, so it stays honest about a row the sweep
   * cannot move, and it is cheap only because the sweep runs it on a tick that has found work
   * rather than on every idle tick — `hasPendingSweep` is the steady-state probe.
   */
  async countSweepStatus(
    manager: EntityManager,
    activeKeyId: string,
    reencrypting = false,
  ): Promise<{ pending: number; total: number }> {
    let pending = 0;
    let total = 0;

    for (const source of SWEEP_SOURCES) {
      const [pendingFilter, parameters] = reencrypting
        ? [
            anyColumn(
              source,
              (marker) =>
                `${plaintext(marker)} OR (${marker} ? '__tsh_enc' AND ${marker} ->> 'k' IS DISTINCT FROM $1)`,
            ),
            [activeKeyId],
          ]
        : [anyColumn(source, plaintext), []];
      const holdsValue = source.markerColumns.map((marker) => `${marker} IS NOT NULL`).join(' OR ');

      const [row] = await manager.query<{ total: string; pending: string }[]>(
        `SELECT count(*) FILTER (WHERE ${holdsValue}) AS total,
                count(*) FILTER (WHERE ${pendingFilter}) AS pending
           FROM ${source.table}`,
        parameters,
      );

      pending += Number(row?.pending ?? 0);
      total += Number(row?.total ?? 0);
    }

    return { pending, total };
  }

  /**
   * Claims up to `batchSize` ids of this table's rows this process can move toward `target`, and
   * locks the matching rows for the caller's transaction with `FOR UPDATE SKIP LOCKED` — so the
   * sweep never blocks a live write, and two replicas sweeping at once simply skip whichever rows
   * the other already holds. No `ORDER BY`: ordering by id would force a walk of the primary key
   * with the predicate as a filter, growing quadratic as a sweep moves the low ids first. Bound by
   * the same predicate as `hasPendingSweep`, so the probe can never report work this claim would
   * not find.
   *
   * Returns ids only, never entities: the caller (`EncryptionSweepService`) loads each row through
   * the source's entity within the same transaction, so the column transformers — not this raw
   * query — do the decrypt and re-encrypt work. A raw `UPDATE` here would bypass them and store
   * plaintext.
   */
  async claimPendingSweepIds(
    manager: EntityManager,
    source: SweepSource,
    target: SweepTarget,
    batchSize: number,
    excludedIds: readonly string[],
  ): Promise<string[]> {
    const [predicate, predicateParameters] = buildSweepPredicate(source, target, excludedIds);
    // The batch size is always the last bind parameter, whichever shape supplied the rest.
    const parameters = [...predicateParameters, batchSize];

    const rows = await manager.query<{ id: string }[]>(
      `SELECT id FROM ${source.table}
       WHERE ${predicate}
       LIMIT $${parameters.length}
       FOR UPDATE SKIP LOCKED`,
      parameters,
    );

    return rows.map((row) => row.id);
  }
}
