import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, ObjectLiteral, Repository } from 'typeorm';
import { AuditRepository } from '../audit/audit.repository';
import { AuditService } from '../audit/audit.service';
import {
  ENCRYPTION_KEY_RESOURCE_TYPE,
  getAuditEntryType,
  type EncryptionAuditAction,
} from '../audit/audit.types';
import { AuditLogEntity } from '../audit/entity/audit-log.entity';
import { AppConfig, AppMode } from '../config/app.config';
import { EncryptionKeyRingService } from './encryption-key-ring.service';
import {
  EncryptionKeysRepository,
  SWEEP_SOURCES,
  type SweepSource,
  type SweepTarget,
} from './encryption-keys.repository';
import { EncryptionFailedError } from './errors/encryption-failed.error';
import { EncryptionKeyNotFoundError } from './errors/encryption-key-not-found.error';
import { EncryptionKeyUnwrapFailedError } from './errors/encryption-key-unwrap-failed.error';

/** The audit vocabulary one sweep direction writes. */
type SweepAuditActions = Readonly<{
  started: EncryptionAuditAction;
  completed: EncryptionAuditAction;
  failed: EncryptionAuditAction;
}>;

/**
 * Moving rows onto the active key: plaintext rows the first time the sweep runs over them, and
 * every row on another key while an operator's re-encryption request stands. The action names are
 * the stored audit vocabulary and keep their original spelling.
 */
const REENCRYPTION_AUDIT: SweepAuditActions = {
  started: 'encryption.reencryption_started',
  completed: 'encryption.reencryption_completed',
  failed: 'encryption.reencryption_failed',
};

/**
 * How many unmovable row ids one process remembers, across both tables. Every probe and claim binds the whole
 * set as a `uuid[]`, so remembering without limit grows the bind parameter of a query that runs
 * every poll interval, at the one time the sweep is already making no progress. A thousand is well
 * past the point where the cause is a misconfiguration an operator has to fix — a wrong
 * key-encryption key, a partial restore — rather than something the sweep can work through.
 */
export const MAX_REMEMBERED_UNMOVABLE_IDS = 1_000;

/** Filed against when a tick failed before it resolved any target. */
const UNKNOWN_KEY_RESOURCE = 'unknown';

/**
 * What one tick works toward, resolved from the ring at the start of the tick. `resourceId` is
 * the key the tick's audit rows are filed against — always the active key — and `key` identifies
 * the target across ticks for the in-memory bookkeeping below: a new key, or a re-encryption
 * request starting or ending, is a new episode with its own `started`/`completed` pair.
 */
type ResolvedTarget = Readonly<{
  key: string;
  target: SweepTarget;
  audit: SweepAuditActions;
  resourceId: string;
}>;

/** A stored value this process cannot read: not a database failure, a property of that one row. */
const isUnreadableStoredValue = (error: unknown): error is Error =>
  error instanceof EncryptionFailedError ||
  error instanceof EncryptionKeyNotFoundError ||
  error instanceof EncryptionKeyUnwrapFailedError;

/**
 * The background sweep that moves every encrypted row — `onboardings.context` and the three
 * `audit_log` payload columns — onto the active key: plaintext rows left by a deployment that
 * predates mandatory encryption or inserted with raw SQL, and, while an operator's re-encryption
 * request stands, rows on any other key. It never decrypts a row to plain JSON. Adding a key
 * sweeps nothing — rotation is lazy, and a row moves to the current key only when it is next
 * written (0026). Same poller shape as `RetryService`
 * (`src/webhook/retry.service.ts`) —
 * skipped in `MODE=api-only`, one immediate poll then `setInterval`, every tick wrapped so a
 * failure is logged and audited but never kills the timer, `onModuleDestroy` clearing the timer
 * and awaiting the in-flight poll — but batched SQL rather than a queue, and started from
 * `onApplicationBootstrap` rather than `onModuleInit`. Nest runs the `onModuleInit` hooks of one
 * module's providers concurrently, so a first poll fired from there would read the ring before
 * `EncryptionKeyRingService`'s boot-time `reload()` had resolved and before `EncryptionModule` had
 * bound the port the column transformer needs; `onApplicationBootstrap` runs only once every
 * module's `onModuleInit` has completed, so the first tick sees the loaded ring.
 *
 * Each tick resolves its target from the ring and, for each `SweepSource` (a table and the
 * entity that owns its encrypted columns), claims up to `ENCRYPTION_SWEEP_BATCH_SIZE` rows not yet
 * there (`EncryptionKeysRepository.claimPendingSweepIds`, `FOR UPDATE SKIP LOCKED`), loads each
 * one through its entity and writes the source's `movedColumns` straight back with
 * `Repository.update` — never raw SQL — so the column transformers do the actual work: decrypting
 * under whichever key the row names, then encrypting under the active key. It must be `update`,
 * not `save`: `save()`
 * diffs the new value against a freshly reloaded copy (`SubjectChangedColumnsComputer`, TypeORM
 * 0.3.25), compares the two *decrypted* values, finds them equal — the plaintext never changes,
 * only its stored form — and silently issues no `UPDATE` at all, whereas `update()` runs the
 * transformer unconditionally for every property named. An onboarding's `updatedAt` is named with
 * its current value so `UpdateQueryBuilder` does not stamp `CURRENT_TIMESTAMP` over it: the column
 * is operator-facing, and a sweep must not make every row read as just-updated.
 *
 * Idempotent by construction: the claim's predicate is "not yet in the target state", so a row
 * already there — moved by this tick, by a peer, or written fresh after the change — is never
 * selected again, and a second change made mid-sweep only moves the target.
 *
 * ### Rows this process cannot move
 *
 * A stored value that fails to decrypt — tampered ciphertext, or a key that stopped resolving
 * between the claim and the load — is a property of that one row, not of the tick. It is skipped,
 * remembered in `unmovableIds` so no later claim selects it again, audited once as
 * `*_failed` naming the table and the row, and left for a peer or a restart to retry; the rest of the batch
 * proceeds. Without this, one such row would head every batch forever and stall the whole sweep.
 * The claim also only ever selects rows on keys the ring can actually read
 * (`SweepTarget.sourceKeyIds`), so an envelope naming a key this process does not hold is never
 * claimed in the first place. `countSweepStatus` still counts every such row as pending, so the
 * operator-facing progress stays honest about work the sweep cannot finish.
 *
 * ### Staleness across replicas
 *
 * `engine` and `engine-worker` run as separate containers (`docker-compose.yml`), so the process
 * running this sweep is never guaranteed to be the one serving reads. Every change to the ring
 * already takes effect one `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS` after it is made (see
 * `EncryptionAdminService`), and the sweep additionally waits longer than that interval after
 * first observing a target before moving anything toward it, so no row is ever rewritten under a
 * key a reading process has not yet had the chance to load.
 *
 * ### Cross-process audit bookkeeping
 *
 * More than one replica can run this sweep at once, so `started`/`completed` cannot be decided
 * from per-process memory alone. `lastObservedPendingCount` and `idleForTargetKey` decide *when*
 * this process bothers to check — on the tick that first reads a positive count for a target and
 * on the tick that first reads zero after it, so a steady-state tick costs one indexed probe — but
 * not whether the row is written. That is derived from the audit log, the one piece of state every
 * replica shares: `recordStartedOnce`/`recordCompletedOnce` take
 * `EncryptionKeysRepository.lockSweepAudit` for the length of one transaction, check whether the
 * row already exists, and insert it only if not, so two replicas racing to record the same step
 * can never both observe "not yet recorded". `completed` is additionally refused unless a
 * `started` exists for the same target, so a sweep a peer ran in its entirety never ends up
 * "completed" with no "started".
 */
@Injectable()
export class EncryptionSweepService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EncryptionSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isShuttingDown = false;
  private activePollPromise: Promise<void> | null = null;

  /** The target this process most recently observed, and when it first saw it — the start delay's clock. */
  private observedTargetKey: string | undefined;
  private observedTargetAt: number | undefined;
  /** The target the last tick worked toward; what a failed tick is audited against. */
  private lastResolvedTarget: ResolvedTarget | undefined;

  /**
   * The pending count this process observed on its previous tick for the currently observed
   * target: `0` at boot, and reset to `0` whenever the target changes, so the first positive count
   * read for a target *is* the start of its episode. A rotation or a switch of direction made while
   * a previous sweep was still under way gets its own `started`, and a process that boots mid-sweep
   * attempts `started` on its first reading too — the audit log, not this counter, decides whether
   * that attempt lands (see "Cross-process audit bookkeeping" above), so a restart never loses an
   * episode and a peer's earlier row is never duplicated.
   */
  private lastObservedPendingCount = 0;

  /**
   * The target this process last found nothing it could claim for — the sweep is caught up, or
   * every remaining row is held by a peer or on `unmovableOnboardingIds`. While this equals the
   * current target, `sweepOnce` re-checks with `hasPendingSweep` — an indexed probe that stops at
   * the first match, or at an empty index — instead of `countSweepStatus`'s full-table count,
   * which would otherwise run on every tick forever once a sweep has finished. Cleared the moment
   * a claim returns rows or the target changes.
   */
  private idleForTargetKey: string | undefined;

  /**
   * Row ids, per table, this process could not move and has audited once; excluded from every
   * later probe and claim so one such row never blocks the rest. Per process and never persisted: a
   * restart retries them, which is right, since the usual cause — a key-encryption key that
   * changed — is fixed by a restart with the right one.
   *
   * Bounded at `MAX_REMEMBERED_UNMOVABLE_IDS`, because the whole set is bound into every probe and
   * claim as a `uuid[]`. Past the cap a row is still skipped, but is no longer remembered, warned
   * about or audited — it is reclaimed and skipped again on later ticks. That degradation is
   * deliberate: a process that cannot read thousands of rows needs an operator, not a larger bind
   * parameter, and `lastReportedUnmovableCap` makes sure it is said once rather than per row.
   */
  private readonly unmovableIds = new Map<SweepSource['table'], Set<string>>(
    SWEEP_SOURCES.map((source) => [source.table, new Set<string>()]),
  );

  /** Whether the cap has already been reported for the target this process is working toward. */
  private lastReportedUnmovableCap: string | undefined;

  constructor(
    private readonly repository: EncryptionKeysRepository,
    private readonly keyRing: EncryptionKeyRingService,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly auditRepository: AuditRepository,
    private readonly auditService: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    const mode = this.configService.getOrThrow<AppMode>('MODE');

    if (mode === AppMode.API_ONLY) {
      return;
    }

    const pollIntervalMs = this.configService.getOrThrow<number>(
      'ENCRYPTION_SWEEP_POLL_INTERVAL_MS',
    );

    void this.runPoll();
    this.timer = setInterval(() => void this.runPoll(), pollIntervalMs);
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    await this.activePollPromise;
  }

  private async runPoll(): Promise<void> {
    if (this.isRunning || this.isShuttingDown) {
      return;
    }

    this.isRunning = true;
    const activePollPromise = this.runPollCycle();
    this.activePollPromise = activePollPromise;

    await activePollPromise;

    if (this.activePollPromise === activePollPromise) {
      this.activePollPromise = null;
    }
  }

  private async runPollCycle(): Promise<void> {
    try {
      await this.sweepOnce();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.error(`ENCRYPTION_SWEEP_FAILED reason=${reason}`);
      await this.recordSweepFailed(error);
    } finally {
      this.isRunning = false;
    }
  }

  private async sweepOnce(): Promise<void> {
    const resolved = this.resolveTarget();

    // The ring provisions an active key at boot, so this is a window between a key retiring and
    // the next reload: there is nothing to move rows onto, and nothing to fail about.
    if (resolved === null) {
      return;
    }

    this.lastResolvedTarget = resolved;

    if (!this.hasWaitedLongEnoughSinceObserving(resolved.key)) {
      return;
    }

    // Steady state: the last claim for this target found nothing this process could move. Ask the
    // indexes whether that is still so before paying for the full count — see `idleForTargetKey`.
    if (this.idleForTargetKey === resolved.key) {
      const hasPending = await this.hasPendingInAnySource(resolved.target);

      if (!hasPending) {
        // The probe answers the same question the count does, so a target that drained while this
        // process was idling has to close its episode here too. Returning without touching
        // `lastObservedPendingCount` would leave a `started` this process recorded with no
        // `completed` ever written — the sweep finishing is exactly when rows stop being pending.
        const previousPending = this.lastObservedPendingCount;
        this.lastObservedPendingCount = 0;

        if (previousPending > 0) {
          await this.recordCompletedOnce(resolved);
        }

        await this.clearSatisfiedReencryption(resolved);

        return;
      }
    }

    // The observable signal both audit decisions are derived from. Read outside the claim's own
    // transaction: this is a plain count, not a lock, and it must reflect the true remaining total
    // even when this tick's claim comes back empty because a peer holds every pending row's lock.
    // Summed over every table: one episode, one `started`/`completed` pair, whichever table the
    // outstanding rows are in. Sources are non-empty only while re-encrypting.
    const { pending } = await this.repository.countSweepStatus(
      this.dataSource.manager,
      resolved.target.activeKeyId,
      resolved.target.sourceKeyIds.length > 0,
    );
    const previousPending = this.lastObservedPendingCount;
    this.lastObservedPendingCount = pending;

    if (pending === 0) {
      this.idleForTargetKey = resolved.key;

      if (previousPending > 0) {
        await this.recordCompletedOnce(resolved);
      }

      await this.clearSatisfiedReencryption(resolved);

      return;
    }

    const isFirstObservedPendingForThisTarget = previousPending === 0;
    const batchSize = this.configService.getOrThrow<number>('ENCRYPTION_SWEEP_BATCH_SIZE');

    const { claimed, moved } = await this.dataSource.transaction(async (manager) => {
      let claimedCount = 0;
      let movedCount = 0;

      for (const source of SWEEP_SOURCES) {
        const ids = await this.repository.claimPendingSweepIds(
          manager,
          source,
          resolved.target,
          batchSize,
          [...this.unmovableIdsOf(source)],
        );
        const entityRepository: Repository<ObjectLiteral> = manager.getRepository(source.entity);
        claimedCount += ids.length;

        for (const id of ids) {
          if (await this.moveRow(entityRepository, source, id, resolved)) {
            movedCount += 1;
          }
        }
      }

      return { claimed: claimedCount, moved: movedCount };
    });

    // Nothing this process can move right now — every pending row is locked by a peer or on its
    // own unmovable list — so later ticks probe cheaply until the indexes report a change.
    this.idleForTargetKey = claimed === 0 ? resolved.key : undefined;

    // No `moved > 0` gate: a tick that observes the 0-to-positive transition but claims nothing
    // this time must still record `started` — see "Cross-process audit bookkeeping".
    if (isFirstObservedPendingForThisTarget) {
      await this.recordStartedOnce(resolved, moved);
    }
  }

  /**
   * Retires an operator's re-encryption request once nothing is left to move onto the active key.
   * The request lives on the key row, so clearing it is what stops every replica widening its
   * sources on the next reload — and why a replica restarting mid-run resumes from the table
   * rather than from memory. Idempotent, so replicas reaching zero together agree; a no-op unless
   * this tick was actually working a re-encryption.
   */
  private async clearSatisfiedReencryption(resolved: ResolvedTarget): Promise<void> {
    if (resolved.target.sourceKeyIds.length === 0) {
      return;
    }

    await this.repository.setReencryptRequestedAt(this.dataSource.manager, null);
  }

  private unmovableIdsOf(source: SweepSource): ReadonlySet<string> {
    return this.unmovableIds.get(source.table) ?? new Set();
  }

  /** Whether any table still holds a row this process could claim; one indexed probe per table. */
  private async hasPendingInAnySource(target: SweepTarget): Promise<boolean> {
    for (const source of SWEEP_SOURCES) {
      if (
        await this.repository.hasPendingSweep(this.dataSource.manager, source, target, [
          ...this.unmovableIdsOf(source),
        ])
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Remembers one id the sweep cannot move, and answers whether the caller should warn and audit
   * it. `false` once the set is full: the row is still skipped, but silently, so a table full of
   * unreadable rows costs one error line per target rather than one warn and one audit row per
   * row per tick.
   */
  private rememberUnmovable(source: SweepSource, id: string, resolved: ResolvedTarget): boolean {
    const remembered = [...this.unmovableIds.values()].reduce((sum, ids) => sum + ids.size, 0);

    if (remembered >= MAX_REMEMBERED_UNMOVABLE_IDS) {
      if (this.lastReportedUnmovableCap !== resolved.key) {
        this.lastReportedUnmovableCap = resolved.key;
        this.logger.error(
          `ENCRYPTION_SWEEP_UNMOVABLE_LIMIT_REACHED limit=${MAX_REMEMBERED_UNMOVABLE_IDS} ` +
            `target=${resolved.key}; further unreadable rows are skipped without an audit row`,
        );
      }

      return false;
    }

    this.unmovableIds.get(source.table)?.add(id);

    return true;
  }

  /**
   * Loads one claimed row through its entity — so the column transformers decrypt it — and writes
   * the source's `movedColumns` straight back with `update`, so they re-encrypt it under the active
   * key. `false` for a row whose stored value this process cannot read: remembered, audited once,
   * and left for a peer or a restart (see the class doc comment). Any other failure is not a
   * property of one row and propagates, failing the tick as a whole.
   */
  private async moveRow(
    entityRepository: Repository<ObjectLiteral>,
    source: SweepSource,
    id: string,
    resolved: ResolvedTarget,
  ): Promise<boolean> {
    try {
      // The claim holds this row's lock for the transaction, so it is there to be found.
      const row = await entityRepository.findOneByOrFail({ id });
      const values: ObjectLiteral = {};

      for (const column of source.movedColumns) {
        values[column] = row[column];
      }

      await entityRepository.update(id, values);

      return true;
    } catch (error) {
      if (!isUnreadableStoredValue(error)) {
        throw error;
      }

      if (!this.rememberUnmovable(source, id, resolved)) {
        return false;
      }

      this.logger.warn(
        `ENCRYPTION_SWEEP_ROW_UNREADABLE table=${source.table} rowId=${id} reason=${error.name}`,
      );
      await this.recordRowFailed(resolved, source, id, error);

      return false;
    }
  }

  private resolveTarget(): ResolvedTarget | null {
    const activeKeyId = this.keyRing.activeKeyId();

    if (activeKeyId === null) {
      return null;
    }

    // Only plaintext rows are pending in the steady state. A row already carrying an envelope is in
    // an acceptable state whichever key it names, so there is nothing to move it off and
    // `sourceKeyIds` is empty — which is what makes a rotation generate no sweep work at all.
    // Unless an operator has asked for a re-encryption, which is precisely the request to widen
    // that back out; its own target key, so it opens an audit episode separate from the sweep of
    // plaintext rows that may have preceded it.
    const reencrypting = this.keyRing.isReencryptionRequested();
    const sourceKeyIds = reencrypting
      ? this.keyRing.resolvableKeyIds().filter((id) => id !== activeKeyId)
      : [];

    return {
      key: reencrypting ? `reencrypt:${activeKeyId}` : activeKeyId,
      target: { activeKeyId, sourceKeyIds },
      audit: REENCRYPTION_AUDIT,
      resourceId: activeKeyId,
    };
  }

  /**
   * See "Staleness across replicas" in the class doc comment. Resets the clock whenever the target
   * differs from the one this process last observed — including the very first call — and only
   * allows a batch once strictly more than `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS` has elapsed
   * since that reset. A change of target also opens a new audit episode: the pending baseline
   * becomes `0`, so the next positive count records `started` (see `lastObservedPendingCount`).
   */
  private hasWaitedLongEnoughSinceObserving(targetKey: string): boolean {
    const now = Date.now();

    if (this.observedTargetKey !== targetKey) {
      this.lastObservedPendingCount = 0;
      this.idleForTargetKey = undefined;
      this.observedTargetKey = targetKey;
      this.observedTargetAt = now;

      return false;
    }

    const refreshIntervalMs = this.configService.getOrThrow<number>(
      'ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS',
    );

    return now - (this.observedTargetAt ?? now) > refreshIntervalMs;
  }

  /**
   * Whether the audit log already has a row for this exact action and resource — the
   * cross-process, durable source of truth `recordStartedOnce`/`recordCompletedOnce` check before
   * writing. Queries `AuditLogEntity` directly, on the caller's own transaction manager, rather
   * than through `AuditService.list`: this must run inside the same transaction as
   * `EncryptionKeysRepository.lockSweepAudit` and the insert that may follow it, and a call that
   * opened its own transaction would not be serialized against whichever peer holds that lock.
   */
  private async hasRecordedEncryptionEvent(
    manager: EntityManager,
    action: EncryptionAuditAction,
    resourceId: string,
  ): Promise<boolean> {
    const count = await manager.getRepository(AuditLogEntity).count({
      where: { action, resourceType: ENCRYPTION_KEY_RESOURCE_TYPE, resourceId },
    });

    return count > 0;
  }

  /**
   * Records this target's `started` exactly once regardless of how many processes are sweeping —
   * see "Cross-process audit bookkeeping". The one write in `src/encryption` that does not go
   * through `AuditService.logEncryption`, deliberately: that method always opens its own
   * transaction, which would not share this one's advisory lock, so the check and the insert
   * would no longer be atomic against each other. Best effort in every other sense; a failed
   * attempt must never abandon a sweep it was reporting on.
   */
  private async recordStartedOnce(resolved: ResolvedTarget, rowsMoved: number): Promise<void> {
    try {
      await this.dataSource.transaction(async (manager) => {
        await this.repository.lockSweepAudit(manager, resolved.audit.started, resolved.resourceId);

        if (
          await this.hasRecordedEncryptionEvent(
            manager,
            resolved.audit.started,
            resolved.resourceId,
          )
        ) {
          return;
        }

        await this.auditRepository.insert(manager, {
          actorType: 'system',
          actorId: 'engine',
          action: resolved.audit.started,
          entryType: getAuditEntryType(resolved.audit.started),
          resourceType: ENCRYPTION_KEY_RESOURCE_TYPE,
          resourceId: resolved.resourceId,
          metadata: { keyId: resolved.resourceId, rowsMoved },
        });
      });
    } catch (error) {
      this.logger.warn(
        `Unable to record ${resolved.audit.started} audit event`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Records this target's `completed` exactly once, and only once a `started` exists for it —
   * never both unaudited *and* completed. Same lock-then-check shape as `recordStartedOnce`.
   */
  private async recordCompletedOnce(resolved: ResolvedTarget): Promise<void> {
    try {
      await this.dataSource.transaction(async (manager) => {
        await this.repository.lockSweepAudit(
          manager,
          resolved.audit.completed,
          resolved.resourceId,
        );

        const hasStarted = await this.hasRecordedEncryptionEvent(
          manager,
          resolved.audit.started,
          resolved.resourceId,
        );

        if (!hasStarted) {
          // No `started` was ever recorded for this episode — a peer processed all of it while
          // holding every pending row's lock — and `completed` alone would be worse than neither.
          return;
        }

        if (
          await this.hasRecordedEncryptionEvent(
            manager,
            resolved.audit.completed,
            resolved.resourceId,
          )
        ) {
          return;
        }

        await this.auditRepository.insert(manager, {
          actorType: 'system',
          actorId: 'engine',
          action: resolved.audit.completed,
          entryType: getAuditEntryType(resolved.audit.completed),
          resourceType: ENCRYPTION_KEY_RESOURCE_TYPE,
          resourceId: resolved.resourceId,
          metadata: { keyId: resolved.resourceId },
        });
      });
    } catch (error) {
      this.logger.warn(
        `Unable to record ${resolved.audit.completed} audit event`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /** One row per unreadable row, per process lifetime — the skip set is what dedupes it. */
  private async recordRowFailed(
    resolved: ResolvedTarget,
    source: SweepSource,
    rowId: string,
    error: Error,
  ): Promise<void> {
    try {
      await this.auditService.logEncryption(this.dataSource, {
        action: resolved.audit.failed,
        actorType: 'system',
        actorId: 'engine',
        resourceId: resolved.resourceId,
        metadata: {
          keyId: resolved.resourceId,
          // `EncryptionAuditMetadata` has no slot for a table, so a row outside `onboardings` is
          // named `<table>:<id>` — the prefix is what tells the two tables' rows apart.
          onboardingId: source.table === 'onboardings' ? rowId : `${source.table}:${rowId}`,
          reason: error.name,
        },
      });
    } catch (auditError) {
      this.logger.warn(
        `Unable to record ${resolved.audit.failed} audit event`,
        auditError instanceof Error ? auditError.stack : undefined,
      );
    }
  }

  /** A tick that failed as a whole — a database error, never a single unreadable row. */
  private async recordSweepFailed(error: unknown): Promise<void> {
    const audit = this.lastResolvedTarget?.audit ?? REENCRYPTION_AUDIT;
    const resourceId = this.lastResolvedTarget?.resourceId ?? UNKNOWN_KEY_RESOURCE;

    try {
      await this.auditService.logEncryption(this.dataSource, {
        action: audit.failed,
        actorType: 'system',
        actorId: 'engine',
        resourceId,
        metadata: {
          keyId: resourceId,
          reason: error instanceof Error ? error.name : 'UnknownError',
        },
      });
    } catch (auditError) {
      this.logger.warn(
        `Unable to record ${audit.failed} audit event`,
        auditError instanceof Error ? auditError.stack : undefined,
      );
    }
  }
}
