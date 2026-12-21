import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditRepository } from '../audit/audit.repository';
import { AuditService } from '../audit/audit.service';
import { AuditLogEntity } from '../audit/entity/audit-log.entity';
import { AppConfig, AppMode } from '../config/app.config';
import { CustomerEntity } from '../customers/entity/customer.entity';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { EncryptionKeyRingService } from './encryption-key-ring.service';
import {
  AUDIT_LOG_SWEEP_SOURCE,
  CUSTOMERS_SWEEP_SOURCE,
  EncryptionKeysRepository,
  ONBOARDINGS_SWEEP_SOURCE,
  SIGNING_SECRETS_SWEEP_SOURCE,
  type SweepSource,
} from './encryption-keys.repository';
import { EncryptionSweepService, MAX_REMEMBERED_UNMOVABLE_IDS } from './encryption-sweep.service';
import { EncryptionFailedError } from './errors/encryption-failed.error';

const ACTIVE_KEY = 'key-active';
const OLD_KEY = 'key-old';
const UPDATED_AT = new Date('2026-02-03T04:05:06.000Z');

type AuditedInput = { action: string; resourceId: string; metadata: Record<string, unknown> };

describe('EncryptionSweepService', () => {
  const waitForImmediatePoll = async () => {
    for (let index = 0; index < 50; index += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const createHarness = (
    options: {
      mode?: AppMode;
      pollIntervalMs?: number;
      batchSize?: number;
      refreshIntervalMs?: number;
      /** What `countSweepStatus` reports as pending before any claim on this tick. */
      pending?: number;
      /** `null` models the window in which the ring holds no active key. */
      activeKeyId?: string | null;
      resolvableKeyIds?: string[];
      /** Models an operator's standing request to move every row onto the active key. */
      reencrypting?: boolean;
    } = {},
  ) => {
    const mode = options.mode ?? AppMode.WORKER_ONLY;
    const pollIntervalMs = options.pollIntervalMs ?? 1000;
    const batchSize = options.batchSize ?? 100;
    // Zero by default so only the very first ("observation") tick is deferred by the start delay
    // and every subsequent tick in most tests proceeds; the delay itself gets its own `describe`
    // block below with realistic, non-zero values.
    const refreshIntervalMs = options.refreshIntervalMs ?? 0;

    const onboardingRepositoryMock = {
      findOneByOrFail: jest.fn().mockImplementation(async ({ id }: { id: string }) =>
        Object.assign(new OnboardingEntity(), {
          id,
          context: { applicantId: id },
          documentExpiry: null,
          updatedAt: UPDATED_AT,
        }),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    const customerRepositoryMock = {
      findOneByOrFail: jest.fn().mockImplementation(async ({ id }: { id: string }) =>
        Object.assign(new CustomerEntity(), {
          id,
          documentExpiry: { expiresAt: '2030-01-01' },
        }),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    // A minimal fake of the audit log's own existence check, backing `hasRecordedEncryptionEvent`:
    // `auditRepository.insert` below records `${action}:${resourceId}` into this set, and `count`
    // reports whether it is there — so a `started` this same test run already inserted really is
    // found by a later `completed` check, exactly as against real Postgres.
    const auditedEvents = new Set<string>();

    const auditLogRepositoryMock = {
      findOneByOrFail: jest.fn().mockImplementation(async ({ id }: { id: string }) =>
        Object.assign(new AuditLogEntity(), {
          id,
          before: null,
          after: { status: 'x' },
          metadata: { rowId: id },
        }),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      count: jest
        .fn()
        .mockImplementation(async ({ where }: { where: { action: string; resourceId: string } }) =>
          auditedEvents.has(`${where.action}:${where.resourceId}`) ? 1 : 0,
        ),
    };

    const manager = {
      getRepository: jest.fn().mockImplementation((entity: unknown) => {
        if (entity === AuditLogEntity) {
          return auditLogRepositoryMock;
        }

        return entity === CustomerEntity ? customerRepositoryMock : onboardingRepositoryMock;
      }),
    } as unknown as EntityManager;

    const dataSource = {
      transaction: jest.fn(async (callback: (manager: EntityManager) => unknown) =>
        callback(manager),
      ),
      manager,
    } as unknown as DataSource;

    const countSweepStatusMock = jest
      .fn()
      .mockResolvedValue({ pending: options.pending ?? 0, total: options.pending ?? 0 });
    // Delegates to `countSweepStatus`'s current resolution by default, so a test that never
    // touches the steady-state probe directly sees the probe agree with the count.
    const hasPendingSweepMock = jest.fn().mockImplementation(async () => {
      const { pending } = (await countSweepStatusMock()) as { pending: number };
      return pending > 0;
    });

    // One queue per table, so a test scripting what the onboardings claim returns is not disturbed
    // by the audit_log claim that follows it within the same tick.
    const claimOnboardings = jest.fn().mockResolvedValue([]);
    const claimCustomers = jest.fn().mockResolvedValue([]);
    const claimAuditLog = jest.fn().mockResolvedValue([]);

    const repository = {
      claimPendingSweepIds: jest
        .fn()
        .mockImplementation(async (_manager: unknown, source: SweepSource) => {
          const claims = {
            onboardings: claimOnboardings,
            customers: claimCustomers,
            audit_log: claimAuditLog,
            organization_signing_secrets: jest.fn().mockResolvedValue([]),
          };

          return claims[source.table]();
        }),
      countSweepStatus: countSweepStatusMock,
      hasPendingSweep: hasPendingSweepMock,
      lockSweepAudit: jest.fn().mockResolvedValue(undefined),
      setReencryptRequestedAt: jest.fn().mockResolvedValue(1),
    } as unknown as EncryptionKeysRepository;

    const activeKeyId = options.activeKeyId === undefined ? ACTIVE_KEY : options.activeKeyId;
    const keyRing = {
      activeKeyId: jest.fn().mockReturnValue(activeKeyId),
      resolvableKeyIds: jest
        .fn()
        .mockReturnValue(
          options.resolvableKeyIds ?? [ACTIVE_KEY, OLD_KEY].filter((id) => id !== null),
        ),
      isReencryptionRequested: jest.fn().mockReturnValue(options.reencrypting ?? false),
    } as unknown as EncryptionKeyRingService;

    const auditService = {
      logEncryption: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    const auditRepository = {
      insert: jest.fn().mockImplementation(async (_manager: unknown, input: AuditedInput) => {
        auditedEvents.add(`${input.action}:${input.resourceId}`);
        return undefined;
      }),
    } as unknown as AuditRepository;

    const configService = {
      getOrThrow: jest.fn().mockImplementation((key: keyof AppConfig) => {
        switch (key) {
          case 'MODE':
            return mode;
          case 'ENCRYPTION_SWEEP_POLL_INTERVAL_MS':
            return pollIntervalMs;
          case 'ENCRYPTION_SWEEP_BATCH_SIZE':
            return batchSize;
          case 'ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS':
            return refreshIntervalMs;
          default:
            throw new Error(`Unexpected config key: ${String(key)}`);
        }
      }),
    } as unknown as ConfigService<AppConfig, true>;

    const service = new EncryptionSweepService(
      repository,
      keyRing,
      dataSource,
      configService,
      auditRepository,
      auditService,
    );

    const insertedActions = (action: string): AuditedInput[] =>
      (auditRepository.insert as jest.Mock).mock.calls
        .map(([, input]) => input as AuditedInput)
        .filter((input) => input.action === action);

    return {
      service,
      repository: repository as unknown as {
        claimPendingSweepIds: jest.Mock;
        countSweepStatus: jest.Mock;
        hasPendingSweep: jest.Mock;
        lockSweepAudit: jest.Mock;
        setReencryptRequestedAt: jest.Mock;
      },
      keyRing: keyRing as unknown as {
        activeKeyId: jest.Mock;
        resolvableKeyIds: jest.Mock;
        isReencryptionRequested: jest.Mock;
      },
      claimOnboardings,
      claimCustomers,
      claimAuditLog,
      auditLogRepositoryMock,
      customerRepositoryMock,
      dataSource: dataSource as unknown as { transaction: jest.Mock },
      manager,
      onboardingRepositoryMock,
      auditedEvents,
      auditService: auditService as unknown as { logEncryption: jest.Mock },
      auditRepository: auditRepository as unknown as { insert: jest.Mock },
      configService: configService as unknown as { getOrThrow: jest.Mock },
      insertedActions,
    };
  };

  /** Runs the deferred observation tick, then one real tick. */
  const startAndTick = async (service: EncryptionSweepService) => {
    service.onApplicationBootstrap();
    await waitForImmediatePoll();
    jest.advanceTimersByTime(1000);
    await waitForImmediatePoll();
  };

  const tick = async () => {
    jest.advanceTimersByTime(1000);
    await waitForImmediatePoll();
  };

  /** `waitForImmediatePoll` with a caller-chosen depth, for a tick that awaits once per row. */
  const drainMicrotasks = async (times = 50) => {
    for (let index = 0; index < times; index += 1) {
      await Promise.resolve();
    }
  };

  describe('lifecycle', () => {
    it('starts no timer in api-only mode', () => {
      const harness = createHarness({ mode: AppMode.API_ONLY });

      harness.service.onApplicationBootstrap();

      expect(harness.configService.getOrThrow).toHaveBeenCalledWith('MODE');
      expect(harness.configService.getOrThrow).not.toHaveBeenCalledWith(
        'ENCRYPTION_SWEEP_POLL_INTERVAL_MS',
      );
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each([AppMode.WORKER_ONLY, AppMode.ALL])(
      'starts an immediate poll and an interval in %s mode',
      async (mode) => {
        const harness = createHarness({ mode });

        harness.service.onApplicationBootstrap();
        await waitForImmediatePoll();

        expect(harness.keyRing.activeKeyId).toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(1);
      },
    );

    it('clears its timer on module destroy', async () => {
      const harness = createHarness();

      harness.service.onApplicationBootstrap();
      await waitForImmediatePoll();
      expect(jest.getTimerCount()).toBe(1);

      await harness.service.onModuleDestroy();

      expect(jest.getTimerCount()).toBe(0);
    });

    it('waits for the in-flight poll before completing module destroy, and starts no new poll after shutdown begins', async () => {
      const harness = createHarness({ pending: 1 });
      let resolveCount: (() => void) | undefined;
      let destroyResolved = false;

      harness.repository.countSweepStatus.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveCount = () => resolve({ pending: 1, total: 1 });
          }),
      );

      await startAndTick(harness.service); // this tick is now blocked inside the count

      const destroyPromise = harness.service.onModuleDestroy().then(() => {
        destroyResolved = true;
      });
      await waitForImmediatePoll();
      expect(destroyResolved).toBe(false);

      await tick(); // the timer is gone; no second count may start
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);

      resolveCount?.();
      await destroyPromise;

      expect(destroyResolved).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('the start delay after first observing a target', () => {
    it('does not query pending status until longer than the key-ring refresh interval has elapsed since first observing it', async () => {
      const harness = createHarness({ pollIntervalMs: 500, refreshIntervalMs: 1000, pending: 1 });

      harness.service.onApplicationBootstrap();
      await waitForImmediatePoll(); // t=0: first observes the target
      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();

      jest.advanceTimersByTime(500); // t=500, elapsed 500 <= 1000
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();

      jest.advanceTimersByTime(500); // t=1000, elapsed exactly 1000 — must be longer than, not equal
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();

      jest.advanceTimersByTime(500); // t=1500, elapsed 1500 > 1000
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).toHaveBeenCalledWith(
        harness.manager,
        ACTIVE_KEY,
        false,
      );
    });

    it('resets the wait if the target changes before the delay elapses', async () => {
      const harness = createHarness({ pollIntervalMs: 500, refreshIntervalMs: 1000, pending: 1 });

      harness.keyRing.activeKeyId.mockReturnValue('key-a');
      harness.service.onApplicationBootstrap();
      await waitForImmediatePoll(); // observes key-a at t=0

      jest.advanceTimersByTime(500); // t=500: still key-a, elapsed 500, deferred
      await waitForImmediatePoll();

      harness.keyRing.activeKeyId.mockReturnValue('key-b'); // a rotation lands
      jest.advanceTimersByTime(500); // t=1000: sees key-b for the first time, resets the clock
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1000); // t=2000: only 1000ms since observing key-b, not yet "longer than"
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();

      jest.advanceTimersByTime(500); // t=2500: 1500ms since observing key-b — past the delay
      await waitForImmediatePoll();
      expect(harness.repository.countSweepStatus).toHaveBeenCalledWith(
        harness.manager,
        'key-b',
        false,
      );
    });
  });

  describe('the target', () => {
    it('sweeps plaintext rows onto the active key and names no source key, so a rotation moves nothing', async () => {
      const harness = createHarness({
        pending: 1,
        resolvableKeyIds: [ACTIVE_KEY, OLD_KEY, 'older'],
      });

      await startAndTick(harness.service);

      // `OLD_KEY` and `older` are both readable, and under the eager sweep both would have been
      // sources. Rotation is lazy: a row already carrying an envelope stays on whichever key it
      // names until it is next written, so only plaintext rows are claimed.
      for (const source of [ONBOARDINGS_SWEEP_SOURCE, AUDIT_LOG_SWEEP_SOURCE]) {
        expect(harness.repository.claimPendingSweepIds).toHaveBeenCalledWith(
          harness.manager,
          source,
          { activeKeyId: ACTIVE_KEY, sourceKeyIds: [] },
          100,
          [],
        );
      }
    });

    it("widens back to every readable key while an operator's re-encryption request stands", async () => {
      const harness = createHarness({
        pending: 2,
        reencrypting: true,
        resolvableKeyIds: [ACTIVE_KEY, OLD_KEY, 'older'],
      });

      await startAndTick(harness.service);

      // The one state where a row already carrying an envelope is work again, because the operator
      // asked for every row to leave the key it names.
      // Both tables: a re-encryption moves the audit trail's payloads off the old keys too.
      for (const source of [ONBOARDINGS_SWEEP_SOURCE, AUDIT_LOG_SWEEP_SOURCE]) {
        expect(harness.repository.claimPendingSweepIds).toHaveBeenCalledWith(
          harness.manager,
          source,
          { activeKeyId: ACTIVE_KEY, sourceKeyIds: [OLD_KEY, 'older'] },
          100,
          [],
        );
      }
      expect(harness.repository.countSweepStatus).toHaveBeenCalledWith(
        harness.manager,
        ACTIVE_KEY,
        true,
      );
    });

    it('clears the re-encryption request once nothing is left to move', async () => {
      const harness = createHarness({ pending: 0, reencrypting: true });

      await startAndTick(harness.service);

      // Self-retiring: the request lives on the key row, so clearing it is what stops every
      // replica widening its sources on the next reload.
      expect(harness.repository.setReencryptRequestedAt).toHaveBeenCalledWith(
        harness.manager,
        null,
      );
    });

    it('keeps the re-encryption request while any table still has rows to move', async () => {
      const harness = createHarness({ pending: 1, reencrypting: true });

      await startAndTick(harness.service);

      expect(harness.repository.setReencryptRequestedAt).not.toHaveBeenCalled();
    });

    it('moves nothing, and never decrypts toward plain JSON, while the ring holds no active key', async () => {
      const harness = createHarness({ pending: 1, activeKeyId: null, resolvableKeyIds: [OLD_KEY] });

      await startAndTick(harness.service);
      await tick();

      expect(harness.repository.countSweepStatus).not.toHaveBeenCalled();
      expect(harness.repository.claimPendingSweepIds).not.toHaveBeenCalled();
      expect(harness.repository.hasPendingSweep).not.toHaveBeenCalled();
      expect(harness.auditRepository.insert).not.toHaveBeenCalled();
    });
  });

  describe('moving a row', () => {
    it('loads each claimed row through the entity and writes it back with update(), never save()', async () => {
      // `save()` would diff the (unchanged) decrypted value against a freshly reloaded copy and
      // silently skip the write; only `update()` reaches the transformer unconditionally.
      const harness = createHarness({ pending: 1 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1']);

      await startAndTick(harness.service);

      expect(harness.onboardingRepositoryMock.findOneByOrFail).toHaveBeenCalledWith({ id: 'o1' });
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledWith('o1', {
        context: { applicantId: 'o1' },
        documentExpiry: null,
        updatedAt: UPDATED_AT,
      });
      expect(harness.onboardingRepositoryMock).not.toHaveProperty('save');
    });

    it('moves a customer with its document expiry only, through update()', async () => {
      const harness = createHarness({ pending: 1 });
      harness.claimCustomers.mockResolvedValueOnce(['c1']);

      await startAndTick(harness.service);

      expect(harness.customerRepositoryMock.update).toHaveBeenCalledWith('c1', {
        documentExpiry: { expiresAt: '2030-01-01' },
      });
      expect(harness.onboardingRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('moves a plaintext audit row with all three payload columns, through update()', async () => {
      const harness = createHarness({ pending: 1 });
      harness.claimAuditLog.mockResolvedValueOnce(['a1']);

      await startAndTick(harness.service);

      expect(harness.auditLogRepositoryMock.findOneByOrFail).toHaveBeenCalledWith({ id: 'a1' });
      // Nullable `before` is named too: omitting it would leave that column unsealed.
      expect(harness.auditLogRepositoryMock.update).toHaveBeenCalledWith('a1', {
        before: null,
        after: { status: 'x' },
        metadata: { rowId: 'a1' },
      });
      expect(harness.onboardingRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('moves rows of every table in one tick, and counts the progress of all together', async () => {
      const harness = createHarness({ pending: 3 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1']);
      harness.claimCustomers.mockResolvedValueOnce(['c1']);
      harness.claimAuditLog.mockResolvedValueOnce(['a1']);

      await startAndTick(harness.service);

      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledTimes(1);
      expect(harness.customerRepositoryMock.update).toHaveBeenCalledTimes(1);
      expect(harness.auditLogRepositoryMock.update).toHaveBeenCalledTimes(1);
      expect(harness.insertedActions('encryption.reencryption_started')).toEqual([
        expect.objectContaining({ metadata: { keyId: ACTIVE_KEY, rowsMoved: 3 } }),
      ]);
    });

    it("threads the row's own updatedAt through, so TypeORM does not re-stamp it", async () => {
      // `UpdateQueryBuilder.createUpdateExpression` (TypeORM 0.3.25) appends
      // `updated_at = CURRENT_TIMESTAMP` only when `@UpdateDateColumn` is not already among the
      // partial entity's own keys.
      const harness = createHarness({ pending: 1 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1']);

      await startAndTick(harness.service);

      const [, patch] = harness.onboardingRepositoryMock.update.mock.calls[0];
      expect(patch.updatedAt).toBe(UPDATED_AT);
    });

    it('is idempotent: a second sweep over rows already in the target state performs no second write', async () => {
      const harness = createHarness({ pending: 1 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1']).mockResolvedValueOnce([]); // already on the active key the second time around

      await startAndTick(harness.service);
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledTimes(1);

      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 1 });
      await tick();
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledTimes(1);
    });

    it('skips a row whose stored value it cannot read, audits it once, and moves the rest of the batch', async () => {
      const harness = createHarness({ pending: 3 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1', 'poison', 'o3']);
      harness.onboardingRepositoryMock.findOneByOrFail.mockImplementation(
        async ({ id }: { id: string }) => {
          if (id === 'poison') {
            throw new EncryptionFailedError('ciphertext failed authentication');
          }

          return Object.assign(new OnboardingEntity(), { id, context: {}, updatedAt: UPDATED_AT });
        },
      );

      await startAndTick(harness.service);

      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledTimes(2);
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledWith('o1', expect.anything());
      expect(harness.onboardingRepositoryMock.update).toHaveBeenCalledWith('o3', expect.anything());
      expect(harness.auditService.logEncryption).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logEncryption).toHaveBeenCalledWith(harness.dataSource, {
        action: 'encryption.reencryption_failed',
        actorType: 'system',
        actorId: 'engine',
        resourceId: ACTIVE_KEY,
        metadata: {
          keyId: ACTIVE_KEY,
          table: 'onboardings',
          onboardingId: 'poison',
          reason: 'EncryptionFailedError',
        },
      });
    });

    it('names an unreadable audit row with its table, so it cannot be mistaken for an onboarding', async () => {
      const harness = createHarness({ pending: 1 });
      harness.claimAuditLog.mockResolvedValueOnce(['bad-audit']);
      harness.auditLogRepositoryMock.findOneByOrFail.mockRejectedValue(
        new EncryptionFailedError('ciphertext failed authentication'),
      );

      await startAndTick(harness.service);

      expect(harness.auditService.logEncryption).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          action: 'encryption.reencryption_failed',
          metadata: {
            keyId: ACTIVE_KEY,
            table: 'audit_log',
            rowId: 'bad-audit',
            reason: 'EncryptionFailedError',
          },
        }),
      );

      // Excluded from the audit_log claim only: the two tables' ids are remembered apart.
      await tick();
      expect(harness.repository.claimPendingSweepIds).toHaveBeenCalledWith(
        harness.manager,
        AUDIT_LOG_SWEEP_SOURCE,
        expect.anything(),
        100,
        ['bad-audit'],
      );
      expect(harness.repository.claimPendingSweepIds).toHaveBeenCalledWith(
        harness.manager,
        ONBOARDINGS_SWEEP_SOURCE,
        expect.anything(),
        100,
        [],
      );
    });

    it('stops remembering unreadable rows at the cap, so the bind parameter cannot grow without limit', async () => {
      const overflowing = MAX_REMEMBERED_UNMOVABLE_IDS + 1;
      const ids = Array.from({ length: overflowing }, (_, index) => `poison-${index}`);
      const harness = createHarness({ pending: overflowing });
      harness.claimOnboardings.mockResolvedValueOnce(ids).mockResolvedValue([]);
      harness.onboardingRepositoryMock.findOneByOrFail.mockRejectedValue(
        new EncryptionFailedError('unreadable'),
      );

      harness.service.onApplicationBootstrap();
      await drainMicrotasks();
      jest.advanceTimersByTime(1000);
      // A batch this size needs far more than `waitForImmediatePoll`'s fixed drain: every row
      // awaits its own load, catch and audit write.
      await drainMicrotasks(overflowing * 10);

      // The row past the cap is still skipped, but silently: no second audit row, and nothing
      // added to the set that every later probe and claim binds as a `uuid[]`.
      expect(harness.auditService.logEncryption).toHaveBeenCalledTimes(
        MAX_REMEMBERED_UNMOVABLE_IDS,
      );

      jest.advanceTimersByTime(1000);
      await drainMicrotasks();
      const claims = (
        harness.repository.claimPendingSweepIds.mock.calls as [
          unknown,
          SweepSource,
          unknown,
          number,
          string[],
        ][]
      ).filter(([, source]) => source.table === 'onboardings');
      const excluded = claims[claims.length - 1][4];
      expect(excluded).toHaveLength(MAX_REMEMBERED_UNMOVABLE_IDS);
    });

    it('excludes an unreadable row from every later probe and claim, so it never heads a batch again', async () => {
      const harness = createHarness({ pending: 2 });
      harness.claimOnboardings.mockResolvedValueOnce(['poison', 'o2']).mockResolvedValueOnce([]);
      harness.onboardingRepositoryMock.findOneByOrFail.mockImplementation(
        async ({ id }: { id: string }) => {
          if (id === 'poison') {
            throw new EncryptionFailedError('ciphertext failed authentication');
          }

          return Object.assign(new OnboardingEntity(), { id, context: {}, updatedAt: UPDATED_AT });
        },
      );

      await startAndTick(harness.service);

      harness.repository.countSweepStatus.mockResolvedValue({ pending: 1, total: 2 }); // still counted
      await tick();

      expect(harness.repository.claimPendingSweepIds).toHaveBeenCalledWith(
        harness.manager,
        ONBOARDINGS_SWEEP_SOURCE,
        expect.anything(),
        100,
        ['poison'],
      );

      harness.repository.hasPendingSweep.mockResolvedValue(false); // nothing left this process can move
      await tick();
      expect(harness.repository.hasPendingSweep).toHaveBeenCalledWith(
        harness.manager,
        ONBOARDINGS_SWEEP_SOURCE,
        expect.anything(),
        ['poison'],
      );
      // Audited exactly once, however many ticks pass.
      expect(harness.auditService.logEncryption).toHaveBeenCalledTimes(1);
    });

    it('lets a database failure fail the whole tick, audits it, and resumes on the next tick', async () => {
      const harness = createHarness({ pending: 2 });
      harness.claimOnboardings
        .mockResolvedValueOnce(['batch1'])
        .mockResolvedValueOnce(['batch2'])
        .mockResolvedValueOnce([]);
      harness.onboardingRepositoryMock.update
        .mockResolvedValueOnce({ affected: 1 })
        .mockRejectedValueOnce(new Error('db down'));

      await startAndTick(harness.service); // batch1 written
      expect(harness.onboardingRepositoryMock.update).toHaveBeenNthCalledWith(
        1,
        'batch1',
        expect.anything(),
      );

      await tick(); // batch2 fails as a whole
      expect(harness.auditService.logEncryption).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          action: 'encryption.reencryption_failed',
          resourceId: ACTIVE_KEY,
          metadata: { keyId: ACTIVE_KEY, reason: 'Error' },
        }),
      );

      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 2 });
      await tick(); // resumes
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(3);
    });
  });

  describe('the steady-state probe', () => {
    it('uses the full count, not the probe, while the target has not yet been found idle', async () => {
      const harness = createHarness({ pending: 1 });
      harness.claimOnboardings.mockResolvedValue(['o1']);

      await startAndTick(harness.service);

      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
      expect(harness.repository.hasPendingSweep).not.toHaveBeenCalled();
    });

    it('switches to the probe once a count found nothing pending, and stays there while the probe agrees', async () => {
      const harness = createHarness({ pending: 0 });

      await startAndTick(harness.service); // confirms pending 0 via the full count
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
      expect(harness.repository.hasPendingSweep).not.toHaveBeenCalled();

      harness.repository.hasPendingSweep.mockResolvedValue(false);
      await tick();
      // One probe per table, each over its own partial indexes.
      expect(harness.repository.hasPendingSweep).toHaveBeenCalledTimes(4);
      for (const source of [
        ONBOARDINGS_SWEEP_SOURCE,
        CUSTOMERS_SWEEP_SOURCE,
        AUDIT_LOG_SWEEP_SOURCE,
        SIGNING_SECRETS_SWEEP_SOURCE,
      ]) {
        expect(harness.repository.hasPendingSweep).toHaveBeenCalledWith(
          harness.manager,
          source,
          { activeKeyId: ACTIVE_KEY, sourceKeyIds: [] },
          [],
        );
      }
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);

      await tick();
      expect(harness.repository.hasPendingSweep).toHaveBeenCalledTimes(8);
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
    });

    it('records completed when the probe, not the count, is what finds the target drained', async () => {
      const harness = createHarness({ pending: 5 });
      harness.claimOnboardings.mockResolvedValue([]);

      await startAndTick(harness.service);
      expect(harness.insertedActions('encryption.reencryption_started')).toHaveLength(1);

      // Live writes encrypt the rest before the next tick, so the cheap probe observes the drain
      // and the full count never runs again. Returning there without closing the episode leaves
      // this `started` with no `completed` for as long as the process lives.
      harness.repository.hasPendingSweep.mockResolvedValue(false);
      await tick();

      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
      expect(harness.insertedActions('encryption.reencryption_completed')).toHaveLength(1);
    });

    it('switches to the probe once a claim comes back empty while rows are still pending, since a peer holds them', async () => {
      const harness = createHarness({ pending: 5 });
      harness.claimOnboardings.mockResolvedValue([]);

      await startAndTick(harness.service);
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);

      harness.repository.hasPendingSweep.mockResolvedValue(false);
      await tick();
      expect(harness.repository.hasPendingSweep).toHaveBeenCalledTimes(4);
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);
    });

    it('treats the target as still pending when only the audit log has a plaintext row left', async () => {
      const harness = createHarness({ pending: 0 });

      await startAndTick(harness.service);

      harness.repository.hasPendingSweep.mockImplementation(
        async (_manager: unknown, source: SweepSource) => source.table === 'audit_log',
      );
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 1, total: 1 });
      await tick();

      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(2);
    });

    it('falls back to the full count once the probe finds new work', async () => {
      const harness = createHarness({ pending: 0 });

      await startAndTick(harness.service);

      harness.repository.hasPendingSweep.mockResolvedValue(false);
      await tick();
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(1);

      harness.repository.hasPendingSweep.mockResolvedValue(true);
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 2, total: 2 });
      await tick();
      // Four probes found nothing, then the first probe of the next tick found work and stopped.
      expect(harness.repository.hasPendingSweep).toHaveBeenCalledTimes(5);
      expect(harness.repository.countSweepStatus).toHaveBeenCalledTimes(2);
    });
  });

  describe('auditing', () => {
    it('records started on its first positive reading after boot when no peer has, so a restart mid-sweep never loses the episode', async () => {
      const harness = createHarness({ pending: 2 });
      harness.claimOnboardings
        .mockResolvedValueOnce(['o1'])
        .mockResolvedValueOnce(['o2'])
        .mockResolvedValueOnce([]);

      await startAndTick(harness.service); // first reading after boot: 2 pending, nobody has recorded started
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 1, total: 2 });
      await tick();
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 2 });
      await tick();

      // The audit log, not this process's memory, decides whether `started` exists: it did not, so
      // the first positive reading records it, and the first zero after it records `completed`.
      expect(harness.insertedActions('encryption.reencryption_started')).toEqual([
        expect.objectContaining({
          resourceId: ACTIVE_KEY,
          metadata: { keyId: ACTIVE_KEY, rowsMoved: 1 },
        }),
      ]);
      expect(harness.insertedActions('encryption.reencryption_completed')).toHaveLength(1);
    });

    it('audits started exactly once per sweep, not once per tick, then completed once, when this process observes the sweep begin', async () => {
      const harness = createHarness({ pending: 0 });
      harness.claimOnboardings
        .mockResolvedValueOnce(['o1'])
        .mockResolvedValueOnce(['o2'])
        .mockResolvedValueOnce([]);

      await startAndTick(harness.service); // baseline recorded as 0
      expect(harness.auditRepository.insert).not.toHaveBeenCalled();

      harness.repository.countSweepStatus.mockResolvedValue({ pending: 2, total: 2 });
      harness.repository.hasPendingSweep.mockResolvedValue(true);
      await tick(); // plain rows appear: 0 -> 2, batch 1
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 1, total: 2 });
      await tick(); // batch 2 — same sweep, no second started
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 2 });
      await tick(); // done

      expect(harness.insertedActions('encryption.reencryption_started')).toEqual([
        expect.objectContaining({
          resourceId: ACTIVE_KEY,
          metadata: { keyId: ACTIVE_KEY, rowsMoved: 1 },
        }),
      ]);
      expect(harness.insertedActions('encryption.reencryption_completed')).toEqual([
        expect.objectContaining({ resourceId: ACTIVE_KEY, metadata: { keyId: ACTIVE_KEY } }),
      ]);
    });

    it('records started for a rotation that lands while a previous sweep is still under way', async () => {
      // Regression: the pending baseline used to carry over across targets, so a rotation landing
      // mid-sweep saw a positive previous count and never recorded `started` — and therefore never
      // `completed` either. A change of target is a new episode with a fresh baseline.
      const harness = createHarness({ pending: 50 });
      harness.claimOnboardings.mockResolvedValue(['o1']);
      harness.keyRing.activeKeyId.mockReturnValue('key-a');

      await startAndTick(harness.service); // key-a: 50 pending, started recorded for key-a
      await tick(); // still pending under key-a — the same episode, no second started
      expect(harness.insertedActions('encryption.reencryption_started')).toEqual([
        expect.objectContaining({ resourceId: 'key-a' }),
      ]);

      harness.keyRing.activeKeyId.mockReturnValue('key-b'); // rotation lands with 50 still pending
      await tick(); // observes key-b, resets the clock and the baseline
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 60, total: 60 });
      await tick(); // first count under key-b

      expect(harness.insertedActions('encryption.reencryption_started')).toEqual([
        expect.objectContaining({ resourceId: 'key-a' }),
        expect.objectContaining({ resourceId: 'key-b' }),
      ]);

      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 60 });
      await tick();
      expect(harness.insertedActions('encryption.reencryption_completed')).toEqual([
        expect.objectContaining({ resourceId: 'key-b' }),
      ]);
    });

    it('records completed for a sweep this process did not see start, as long as the audit log already has a started for it', async () => {
      const harness = createHarness({ pending: 2 });
      harness.claimOnboardings.mockResolvedValueOnce(['o1']).mockResolvedValue([]);
      harness.auditedEvents.add(`encryption.reencryption_started:${ACTIVE_KEY}`);

      await startAndTick(harness.service);
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 0, total: 2 });
      await tick();

      expect(harness.insertedActions('encryption.reencryption_started')).toHaveLength(0);
      expect(harness.insertedActions('encryption.reencryption_completed')).toHaveLength(1);
    });

    it('never audits completed when nothing was ever pending', async () => {
      const harness = createHarness({ pending: 0 });

      await startAndTick(harness.service);
      await tick();

      expect(harness.auditService.logEncryption).not.toHaveBeenCalled();
      expect(harness.auditRepository.insert).not.toHaveBeenCalled();
    });

    it('takes the advisory lock for the target before deciding whether to record started', async () => {
      const harness = createHarness({ pending: 0 });

      await startAndTick(harness.service); // baseline 0

      harness.claimOnboardings.mockResolvedValueOnce(['o1']);
      harness.repository.countSweepStatus.mockResolvedValue({ pending: 1, total: 1 });
      harness.repository.hasPendingSweep.mockResolvedValue(true);
      await tick();

      expect(harness.repository.lockSweepAudit).toHaveBeenCalledWith(
        harness.manager,
        'encryption.reencryption_started',
        ACTIVE_KEY,
      );
    });
  });
});
