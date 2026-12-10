import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AppConfig } from '../config/app.config';
import { EncryptionFailedError } from './errors/encryption-failed.error';
import { EncryptionKeyRingService } from './encryption-key-ring.service';
import { EncryptionKeysRepository } from './encryption-keys.repository';
import { EncryptionKeyEntity } from './entity/encryption-key.entity';
import { EncryptionKeyNotConfiguredError } from './errors/encryption-key-not-configured.error';
import { EncryptionMasterKeyMismatchError } from './errors/encryption-master-key-mismatch.error';
import { LocalMasterKeyProvider } from './local-master-key.provider';
import { EncryptionKeyNotFoundError } from './errors/encryption-key-not-found.error';
import { EncryptionKeyUnwrapFailedError } from './errors/encryption-key-unwrap-failed.error';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEK = Buffer.alloc(32, 9);
const KEK_BASE64 = KEK.toString('base64');
const KEK_FINGERPRINT = new LocalMasterKeyProvider(KEK).fingerprint;
const PREVIOUS_KEK = Buffer.alloc(32, 5);
const PREVIOUS_KEK_BASE64 = PREVIOUS_KEK.toString('base64');
const PREVIOUS_FINGERPRINT = new LocalMasterKeyProvider(PREVIOUS_KEK).fingerprint;

/**
 * Wraps/unwraps independently of `EncryptionKeyRingService`, using the same scheme (AES-256-GCM,
 * the key's own id as AAD, `base64(iv || authTag || key)`), so tests can verify the service's own
 * wrap output and construct fixtures without depending on its private methods.
 */
function wrap(aad: string, dataKey: Buffer, kek: Buffer = KEK): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, kek, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString('base64');
}

function unwrap(aad: string, wrapped: string, kek: Buffer = KEK): Buffer {
  const raw = Buffer.from(wrapped, 'base64');
  const iv = raw.subarray(0, IV_BYTES);
  const authTag = raw.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + AUTH_TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, kek, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function fakeRow(overrides: Partial<EncryptionKeyEntity> = {}): EncryptionKeyEntity {
  return Object.assign(new EncryptionKeyEntity(), {
    id: 'key-1',
    wrappedKey: wrap('key-1', Buffer.alloc(32, 1)),
    createdAt: new Date(),
    createdBy: null,
    activatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  });
}

const past = (secondsAgo: number): Date => new Date(Date.now() - secondsAgo * 1000);
const future = (secondsAhead: number): Date => new Date(Date.now() + secondsAhead * 1000);

describe('EncryptionKeyRingService', () => {
  const manager = {} as EntityManager;
  const DEFAULT_REFRESH_INTERVAL_MS = 15000;

  // Fake timers for the whole suite so `onModuleInit`'s `setInterval` never registers a real,
  // process-level timer that outlives a test. Jest's fake timers only virtualize timer APIs; they
  // do not change how microtasks/Promises resolve, so the `await`/`flushMicrotasks` reasoning
  // below is unaffected.
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * An in-memory `encryption_keys`. `lockKeyProvisioning` is a real mutex held until the
   * surrounding transaction ends, so two harnesses sharing one `table` behave like two replicas
   * booting against one database.
   */
  const createTable = (rows: EncryptionKeyEntity[] = []) => {
    let held: Promise<void> = Promise.resolve();

    return { rows, nextRelease: () => held, hold: (next: Promise<void>) => (held = next) };
  };

  const createHarness = (
    options: {
      key?: string;
      previousKey?: string;
      refreshIntervalMs?: number;
      table?: ReturnType<typeof createTable>;
    } = {},
  ) => {
    const refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    const table = options.table ?? createTable();
    const copy = (row: EncryptionKeyEntity) => Object.assign(new EncryptionKeyEntity(), row);

    const releases = new WeakMap<object, () => void>();
    const repository = {
      insert: jest.fn(async (_manager: EntityManager, key: Partial<EncryptionKeyEntity>) => {
        table.rows.push(
          Object.assign(new EncryptionKeyEntity(), {
            createdAt: new Date(),
            deletedAt: null,
            reencryptRequestedAt: null,
            ...key,
          }),
        );
      }),
      findActive: jest.fn(async () => {
        const active = table.rows.find((row) => row.deletedAt === null);

        return active ? copy(active) : null;
      }),
      findAll: jest.fn(async () => table.rows.map(copy)),
      updateWrapping: jest.fn(
        async (_manager: EntityManager, id: string, wrappedKey: string, kekFingerprint: string) => {
          Object.assign(table.rows.find((row) => row.id === id) ?? {}, {
            wrappedKey,
            kekFingerprint,
          });
        },
      ),
      lockKeyProvisioning: jest.fn(async (transactionManager: EntityManager) => {
        const previous = table.nextRelease();
        let release!: () => void;
        table.hold(new Promise<void>((resolve) => (release = resolve)));
        releases.set(transactionManager, release);
        await previous;
      }),
    };

    const dataSource = {
      manager,
      transaction: jest.fn(async (run: (entityManager: EntityManager) => Promise<unknown>) => {
        const transactionManager = {} as EntityManager;

        try {
          return await run(transactionManager);
        } finally {
          releases.get(transactionManager)?.();
        }
      }),
    } as unknown as DataSource;

    const configService = {
      getOrThrow: jest.fn().mockImplementation((key: keyof AppConfig) => {
        if (key === 'ENCRYPTION_KEY') {
          return options.key ?? KEK_BASE64;
        }

        if (key === 'ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS') {
          return refreshIntervalMs;
        }

        throw new Error(`Unexpected config key: ${String(key)}`);
      }),
      // `ENCRYPTION_KEY_PREVIOUS` is optional, so it is the one value read with `get`.
      get: jest.fn().mockImplementation((key: keyof AppConfig) => {
        if (key === 'ENCRYPTION_KEY_PREVIOUS') {
          return options.previousKey;
        }

        throw new Error(`Unexpected config key: ${String(key)}`);
      }),
    } as unknown as ConfigService<AppConfig, true>;

    const sut = new EncryptionKeyRingService(
      repository as unknown as EncryptionKeysRepository,
      dataSource,
      configService,
    );

    return { sut, repository, configService, table };
  };

  /**
   * Advances past the microtask hops between a bare `await` of `reload()`'s own promise (what
   * `reloadSpy.mock.results[n].value` gives back) and the `.catch().finally()` chain `keyFor`
   * attaches to it actually running, which is what clears `reloadInFlight`.
   */
  const flushMicrotasks = async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  };

  describe('wrapping and unwrapping (AAD binding)', () => {
    it('unwraps a key it wrapped itself to the identical 32 bytes, once the row is loaded', async () => {
      const { sut, repository } = createHarness();

      const { id, wrappedKey } = await sut.generateWrappedKey();

      // Independently unwrap what the service produced, to confirm its wrap is correct without
      // reaching into its private state.
      const independentlyUnwrapped = unwrap(id, wrappedKey);
      expect(independentlyUnwrapped).toHaveLength(32);

      repository.findAll.mockResolvedValue([fakeRow({ id, wrappedKey, deletedAt: null })]);
      await sut.reload();

      expect(sut.keyFor(id)).toEqual(independentlyUnwrapped);
    });

    it('fails to unwrap a key wrapped under one id when the row stores it under another', async () => {
      const { sut, repository } = createHarness();
      const wrappedUnderKeyA = wrap('key-a', Buffer.alloc(32, 3));

      repository.findAll.mockResolvedValue([
        fakeRow({ id: 'key-b', wrappedKey: wrappedUnderKeyA, deletedAt: null }),
      ]);

      const error = await sut.reload().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EncryptionFailedError);
    });

    it('never includes the KEK or key material in the thrown error message', async () => {
      const { sut, repository } = createHarness();
      const wrappedUnderKeyA = wrap('key-a', Buffer.alloc(32, 3));

      repository.findAll.mockResolvedValue([
        fakeRow({ id: 'key-b', wrappedKey: wrappedUnderKeyA, deletedAt: null }),
      ]);

      const error = (await sut.reload().catch((caught: unknown) => caught)) as Error;

      expect(error.message).not.toContain(KEK_BASE64);
      expect(error.message).not.toContain(wrappedUnderKeyA);
    });
  });

  describe('inactive key unwrap failures', () => {
    const unwrappableSuperseded = () =>
      fakeRow({
        id: 'bad-old-key',
        deletedAt: past(1),
        // wrapped under the wrong AAD, so unwrapping it fails
        wrappedKey: wrap('someone-elses-id', Buffer.alloc(32, 6)),
      });

    it('completes reload when a superseded key fails to unwrap, excluding only that key', async () => {
      const loggerWarnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { sut, repository } = createHarness();
      const active = fakeRow({
        id: 'active-key',
        deletedAt: null,
        wrappedKey: wrap('active-key', Buffer.alloc(32, 2)),
      });
      repository.findAll.mockResolvedValue([active, unwrappableSuperseded()]);

      await expect(sut.reload()).resolves.toBeUndefined();

      expect(sut.activeKeyId()).toBe('active-key');
      expect(sut.keyFor('active-key')).toEqual(unwrap('active-key', active.wrappedKey));
      expect(sut.resolvableKeyIds()).toEqual(['active-key']);
      expect(loggerWarnSpy).toHaveBeenCalledTimes(1);
      loggerWarnSpy.mockRestore();
    });

    it('throws a distinct, named error naming the id when keyFor is asked for the excluded key', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sut, repository } = createHarness();
      repository.findAll.mockResolvedValue([unwrappableSuperseded()]);

      await sut.reload();

      expect(() => sut.keyFor('bad-old-key')).toThrow(EncryptionKeyUnwrapFailedError);
      expect(() => sut.keyFor('bad-old-key')).toThrow(/bad-old-key/);
      // Distinguishable from an id the ring never saw at all.
      expect(() => sut.keyFor('never-issued')).toThrow(EncryptionKeyNotFoundError);
    });

    it('never reloads a burst of misses for an id it already knows is unwrappable', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sut, repository } = createHarness();
      repository.findAll.mockResolvedValue([unwrappableSuperseded()]);
      await sut.reload();
      const reloadSpy = jest.spyOn(sut, 'reload');

      expect(() => sut.keyFor('bad-old-key')).toThrow(EncryptionKeyUnwrapFailedError);
      expect(() => sut.keyFor('bad-old-key')).toThrow(EncryptionKeyUnwrapFailedError);

      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('still throws and blocks reload when the active key itself fails to unwrap, even alongside a healthy historical key', async () => {
      const { sut, repository } = createHarness();
      const healthyHistorical = fakeRow({
        id: 'old-key',
        deletedAt: past(1),
        wrappedKey: wrap('old-key', Buffer.alloc(32, 4)),
      });
      const unwrappableActive = fakeRow({
        id: 'active-key',
        deletedAt: null,
        wrappedKey: wrap('someone-elses-id', Buffer.alloc(32, 7)),
      });
      repository.findAll.mockResolvedValue([healthyHistorical, unwrappableActive]);

      const error = await sut.reload().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EncryptionFailedError);
      // The ring never applies a partial reload: the previous (empty) state is left in place
      // rather than a state missing only the active key.
      expect(sut.activeKeyId()).toBeNull();
      expect(sut.resolvableKeyIds()).toEqual([]);
    });

    it('leaves a healthy ring of two good keys completely unaffected', async () => {
      const { sut, repository } = createHarness();
      const active = fakeRow({
        id: 'active-key',
        deletedAt: null,
        wrappedKey: wrap('active-key', Buffer.alloc(32, 2)),
      });
      const historical = fakeRow({
        id: 'old-key',
        deletedAt: past(1),
        wrappedKey: wrap('old-key', Buffer.alloc(32, 4)),
      });
      repository.findAll.mockResolvedValue([active, historical]);

      await sut.reload();

      expect(sut.activeKeyId()).toBe('active-key');
      expect(sut.keyFor('active-key')).toEqual(unwrap('active-key', active.wrappedKey));
      expect(sut.keyFor('old-key')).toEqual(unwrap('old-key', historical.wrappedKey));
      expect(sut.resolvableKeyIds()).toEqual(expect.arrayContaining(['active-key', 'old-key']));
    });
  });

  describe('keyFor', () => {
    it('reloads exactly once on a miss, and throws again if the id is still unknown afterwards', async () => {
      const { sut, repository } = createHarness();
      const reloadSpy = jest.spyOn(sut, 'reload');
      repository.findAll.mockResolvedValue([]); // the table still has nothing for this id

      expect(() => sut.keyFor('missing')).toThrow(EncryptionKeyNotFoundError);
      expect(() => sut.keyFor('missing')).toThrow(EncryptionKeyNotFoundError); // same burst
      expect(reloadSpy).toHaveBeenCalledTimes(1); // deduped: not one reload per miss in the loop

      await reloadSpy.mock.results[0].value; // let the in-flight reload actually land
      await flushMicrotasks(); // and let its .finally() clear reloadInFlight

      expect(() => sut.keyFor('missing')).toThrow(EncryptionKeyNotFoundError); // genuinely re-checked
      expect(reloadSpy).toHaveBeenCalledTimes(2);
    });

    it('succeeds once the reloaded table actually contains the key, without reloading a third time', async () => {
      const { sut, repository } = createHarness();
      const reloadSpy = jest.spyOn(sut, 'reload');
      const row = fakeRow({ id: 'late-key', wrappedKey: wrap('late-key', Buffer.alloc(32, 5)) });

      repository.findAll.mockResolvedValue([]);
      expect(() => sut.keyFor('late-key')).toThrow(EncryptionKeyNotFoundError);
      await reloadSpy.mock.results[0].value;
      await flushMicrotasks();

      repository.findAll.mockResolvedValue([row]);
      expect(() => sut.keyFor('late-key')).toThrow(EncryptionKeyNotFoundError); // triggers reload #2
      await reloadSpy.mock.results[1].value;
      await flushMicrotasks();

      expect(sut.keyFor('late-key')).toEqual(unwrap('late-key', row.wrappedKey));
      expect(reloadSpy).toHaveBeenCalledTimes(2);
    });

    it('never reloads at all for a key already in the ring', async () => {
      const { sut, repository } = createHarness();
      const reloadSpy = jest.spyOn(sut, 'reload');
      const row = fakeRow({ id: 'known-key', wrappedKey: wrap('known-key', Buffer.alloc(32, 8)) });
      repository.findAll.mockResolvedValue([row]);
      await sut.reload();
      reloadSpy.mockClear();

      sut.keyFor('known-key');

      expect(reloadSpy).not.toHaveBeenCalled();
    });
  });

  describe('boot', () => {
    const settled = (row: EncryptionKeyEntity) => ({ ...row });

    it('refuses to build a ring without a master key', () => {
      expect(() => createHarness({ key: '  ' })).toThrow(EncryptionKeyNotConfiguredError);
      expect(() => createHarness({ key: '' })).toThrow(/ENCRYPTION_KEY is required/);
    });

    it('rejects a previous key that is not a valid master key', () => {
      expect(() => createHarness({ previousKey: 'not-base64' })).toThrow(/ENCRYPTION_KEY_PREVIOUS/);
    });

    it('treats a blank previous key as unset', async () => {
      const { sut, repository } = createHarness({ previousKey: '   ' });

      await expect(sut.onModuleInit()).resolves.toBeUndefined();
      expect(repository.updateWrapping).not.toHaveBeenCalled();
    });

    it('provisions one active key, stamped with the master key fingerprint, when the table is empty', async () => {
      const { sut, repository, table } = createHarness();
      const before = Date.now();

      await sut.onModuleInit();

      expect(table.rows).toHaveLength(1);
      expect(repository.insert).toHaveBeenCalledTimes(1);
      const [row] = table.rows;
      expect(row).toMatchObject({
        createdBy: 'engine',
        kekFingerprint: KEK_FINGERPRINT,
        deletedAt: null,
        rotationInterval: null,
      });
      expect(row.activatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(sut.activeKeyId()).toBe(row.id); // usable at once, not after a grace window
      expect(unwrap(row.id, row.wrappedKey)).toHaveLength(32);
      expect(sut.keyFor(row.id)).toEqual(unwrap(row.id, row.wrappedKey));
    });

    it('inserts one key when two processes boot against the same empty table at once', async () => {
      const table = createTable();
      const first = createHarness({ table });
      const second = createHarness({ table });

      await Promise.all([first.sut.onModuleInit(), second.sut.onModuleInit()]);

      expect(table.rows).toHaveLength(1);
      expect(first.sut.activeKeyId()).toBe(table.rows[0].id);
      expect(second.sut.activeKeyId()).toBe(table.rows[0].id);

      await first.sut.onModuleDestroy();
      await second.sut.onModuleDestroy();
    });

    it('inserts nothing when an unretired key already exists', async () => {
      const table = createTable([fakeRow({ kekFingerprint: KEK_FINGERPRINT, deletedAt: null })]);
      const { sut, repository } = createHarness({ table });

      await sut.onModuleInit();

      expect(repository.insert).not.toHaveBeenCalled();
      expect(table.rows).toHaveLength(1);
      expect(sut.activeKeyId()).toBe('key-1');
    });

    it('provisions a key beside rows that are all retired', async () => {
      const table = createTable([fakeRow({ kekFingerprint: KEK_FINGERPRINT, deletedAt: past(1) })]);
      const { sut } = createHarness({ table });

      await sut.onModuleInit();

      expect(table.rows).toHaveLength(2);
      expect(sut.activeKeyId()).toBe(table.rows[1].id);
      expect(sut.keyFor('key-1')).toBeDefined(); // the retired key stays readable
    });

    it('stamps the fingerprint on a row from before it was recorded, leaving its material alone', async () => {
      const row = fakeRow({ kekFingerprint: null });
      const table = createTable([row]);
      const { sut, repository } = createHarness({ table });

      await sut.onModuleInit();

      expect(repository.updateWrapping).toHaveBeenCalledWith(
        expect.anything(),
        'key-1',
        row.wrappedKey,
        KEK_FINGERPRINT,
      );
      expect(table.rows[0].kekFingerprint).toBe(KEK_FINGERPRINT);
      expect(table.rows[0].wrappedKey).toBe(row.wrappedKey);
    });

    it('re-wraps an unrecorded row the previous key opens, for an upgrade and a rotation in one restart', async () => {
      const dataKey = Buffer.alloc(32, 14);
      const table = createTable([
        fakeRow({
          id: 'legacy',
          kekFingerprint: null,
          wrappedKey: wrap('legacy', dataKey, PREVIOUS_KEK),
        }),
      ]);
      const { sut, repository } = createHarness({ table, previousKey: PREVIOUS_KEK_BASE64 });

      await sut.onModuleInit();

      expect(repository.updateWrapping).toHaveBeenCalledTimes(1);
      expect(table.rows[0].kekFingerprint).toBe(KEK_FINGERPRINT);
      expect(unwrap('legacy', table.rows[0].wrappedKey)).toEqual(dataKey);
      expect(sut.keyFor('legacy')).toEqual(dataKey);
    });

    it('still fails boot on an unrecorded row neither the current nor the previous key opens', async () => {
      const table = createTable([
        fakeRow({
          id: 'stranger',
          kekFingerprint: null,
          wrappedKey: wrap('stranger', Buffer.alloc(32), Buffer.alloc(32, 99)),
        }),
      ]);
      const { sut } = createHarness({ table, previousKey: PREVIOUS_KEK_BASE64 });

      await expect(sut.onModuleInit()).rejects.toBeInstanceOf(EncryptionMasterKeyMismatchError);
    });

    it('fails boot on an unrecorded row the master key does not open', async () => {
      const table = createTable([
        fakeRow({
          id: 'foreign',
          kekFingerprint: null,
          wrappedKey: wrap('foreign', Buffer.alloc(32), PREVIOUS_KEK),
        }),
      ]);
      const { sut, repository } = createHarness({ table });

      const error = await sut.onModuleInit().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EncryptionMasterKeyMismatchError);
      expect((error as Error).message).toContain('"foreign"');
      expect(repository.insert).not.toHaveBeenCalled();
    });

    it('re-wraps every row under the previous key, retired ones included, and leaves the rest alone', async () => {
      const dataKeyA = Buffer.alloc(32, 11);
      const dataKeyB = Buffer.alloc(32, 12);
      const current = fakeRow({
        id: 'current',
        kekFingerprint: KEK_FINGERPRINT,
        wrappedKey: wrap('current', Buffer.alloc(32, 13)),
        deletedAt: null,
      });
      const table = createTable([
        fakeRow({
          id: 'old-active',
          kekFingerprint: PREVIOUS_FINGERPRINT,
          wrappedKey: wrap('old-active', dataKeyA, PREVIOUS_KEK),
          deletedAt: past(10),
        }),
        fakeRow({
          id: 'old-retired',
          kekFingerprint: PREVIOUS_FINGERPRINT,
          wrappedKey: wrap('old-retired', dataKeyB, PREVIOUS_KEK),
          deletedAt: past(20),
        }),
        current,
      ]);
      const untouched = settled(current);
      const { sut, repository } = createHarness({ table, previousKey: PREVIOUS_KEK_BASE64 });

      await sut.onModuleInit();

      expect(repository.updateWrapping).toHaveBeenCalledTimes(2);
      expect(table.rows.map((row) => row.kekFingerprint)).toEqual([
        KEK_FINGERPRINT,
        KEK_FINGERPRINT,
        KEK_FINGERPRINT,
      ]);
      expect(unwrap('old-active', table.rows[0].wrappedKey)).toEqual(dataKeyA);
      expect(unwrap('old-retired', table.rows[1].wrappedKey)).toEqual(dataKeyB);
      expect(settled(table.rows[2])).toEqual(untouched);
      expect(sut.keyFor('old-retired')).toEqual(dataKeyB); // readable under the new key alone
      expect(repository.insert).not.toHaveBeenCalled();
    });

    it('fails boot, naming the fingerprint, when a row matches neither key', async () => {
      const table = createTable([fakeRow({ kekFingerprint: 'deadbeefdeadbeefdeadbeefdeadbeef' })]);
      const { sut, repository } = createHarness({ table, previousKey: PREVIOUS_KEK_BASE64 });

      const error = await sut.onModuleInit().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EncryptionMasterKeyMismatchError);
      expect((error as Error).message).toContain('deadbeefdeadbeefdeadbeefdeadbeef');
      expect(repository.insert).not.toHaveBeenCalled();
    });

    it('fails boot on a row under the previous key when no previous key is configured', async () => {
      const table = createTable([fakeRow({ kekFingerprint: PREVIOUS_FINGERPRINT })]);
      const { sut } = createHarness({ table });

      await expect(sut.onModuleInit()).rejects.toThrow(new RegExp(PREVIOUS_FINGERPRINT));
    });

    it('fails boot when a row under the master key fingerprint cannot be unwrapped, and starts no timer', async () => {
      const table = createTable([
        fakeRow({
          id: 'corrupt',
          kekFingerprint: KEK_FINGERPRINT,
          wrappedKey: wrap('another-id', Buffer.alloc(32, 2)),
          deletedAt: past(1),
        }),
      ]);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { sut, repository } = createHarness({ table });

      await expect(sut.onModuleInit()).rejects.toBeInstanceOf(EncryptionKeyUnwrapFailedError);

      const callsAtFailure = repository.findAll.mock.calls.length;
      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS * 3);
      expect(repository.findAll.mock.calls.length).toBe(callsAtFailure);
    });

    it('still reports the master key as configured', () => {
      expect(createHarness().sut.isKeyEncryptionKeyConfigured()).toBe(true);
    });
  });

  describe('a peer that changed the keys under a running process', () => {
    it('keeps the cached ring and logs the fingerprint when an interval reload cannot unwrap the active key', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { sut, table } = createHarness();
      await sut.onModuleInit();
      const [bootKey] = table.rows;

      // A peer rotated the master key and minted the next data key under it.
      table.rows.forEach((row) => (row.deletedAt = past(1)));
      table.rows.push(
        fakeRow({
          id: 'peer-key',
          kekFingerprint: 'peer-fingerprint',
          wrappedKey: wrap('peer-key', Buffer.alloc(32, 4), PREVIOUS_KEK),
          deletedAt: null,
        }),
      );

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks();

      expect(errorSpy).toHaveBeenCalledTimes(1); // logged, never thrown
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('peer-fingerprint'));
      expect(sut.keyFor(bootKey.id)).toEqual(unwrap(bootKey.id, bootKey.wrappedKey));
      expect(sut.activeKeyId()).toBe(bootKey.id);

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks(); // the timer survived
      expect(errorSpy).toHaveBeenCalledTimes(2);
      await sut.onModuleDestroy();
    });
  });

  describe('generateWrappedKey', () => {
    it('returns a fresh id and a key that unwraps to 32 bytes under that id', async () => {
      const { sut } = createHarness();

      const first = await sut.generateWrappedKey();
      const second = await sut.generateWrappedKey();

      expect(first.id).not.toEqual(second.id);
      expect(unwrap(first.id, first.wrappedKey)).toHaveLength(32);
    });

    it('records the fingerprint of the master key that wrapped it', async () => {
      const { sut } = createHarness();

      const { kekFingerprint } = await sut.generateWrappedKey();

      expect(kekFingerprint).toBe(KEK_FINGERPRINT);
    });

    it('produces material that fails to unwrap under a different id', async () => {
      const { sut } = createHarness();

      const { id, wrappedKey } = await sut.generateWrappedKey();

      expect(() => unwrap(`${id}-other`, wrappedKey)).toThrow();
    });

    it('never touches the table or the ring', async () => {
      const { sut, repository } = createHarness();

      await sut.generateWrappedKey();

      expect(repository.insert).not.toHaveBeenCalled();
      expect(repository.findAll).not.toHaveBeenCalled();
    });
  });

  describe('activeKeyId', () => {
    it('returns the id of the row whose activation window contains now', async () => {
      const { sut, repository } = createHarness();
      const active = fakeRow({
        id: 'active-key',
        deletedAt: null,
        wrappedKey: wrap('active-key', Buffer.alloc(32, 2)),
      });
      const deleted = fakeRow({
        id: 'old-key',
        deletedAt: past(1),
        wrappedKey: wrap('old-key', Buffer.alloc(32, 4)),
      });
      repository.findAll.mockResolvedValue([active, deleted]);

      await sut.reload();

      expect(sut.activeKeyId()).toBe('active-key');
    });

    it('is null before the first reload and while encryption is off', async () => {
      const { sut, repository } = createHarness();
      expect(sut.activeKeyId()).toBeNull();

      repository.findAll.mockResolvedValue([fakeRow({ deletedAt: past(1) })]);
      await sut.reload();

      expect(sut.activeKeyId()).toBeNull();
      expect(sut.resolvableKeyIds()).toEqual(['key-1']); // still readable, just not written with
    });

    it('is null for a key whose activatedAt has not arrived, and still names the outgoing key until its deletedAt does', async () => {
      const { sut, repository } = createHarness();
      const threshold = future(15);
      const outgoing = fakeRow({
        id: 'outgoing',
        deletedAt: threshold,
        wrappedKey: wrap('outgoing', Buffer.alloc(32, 2)),
      });
      const incoming = fakeRow({
        id: 'incoming',
        activatedAt: threshold,
        deletedAt: null,
        wrappedKey: wrap('incoming', Buffer.alloc(32, 3)),
      });
      repository.findAll.mockResolvedValue([incoming, outgoing]);

      await sut.reload();

      expect(sut.activeKeyId()).toBe('outgoing');
      expect(sut.resolvableKeyIds()).toEqual(expect.arrayContaining(['incoming', 'outgoing']));
    });

    it('flips at the threshold instant itself, without waiting for the next reload', async () => {
      const { sut, repository } = createHarness();
      const threshold = future(15);
      repository.findAll.mockResolvedValue([
        fakeRow({
          id: 'incoming',
          activatedAt: threshold,
          deletedAt: null,
          wrappedKey: wrap('incoming', Buffer.alloc(32, 3)),
        }),
        fakeRow({
          id: 'outgoing',
          deletedAt: threshold,
          wrappedKey: wrap('outgoing', Buffer.alloc(32, 2)),
        }),
      ]);

      await sut.reload();
      expect(sut.activeKeyId()).toBe('outgoing');
      expect(sut.latestDeactivatedKeyId()).toBeNull();

      // Fake timers drive `Date` too: this is the clock crossing the threshold, with no reload.
      jest.setSystemTime(threshold.getTime() + 1);

      expect(repository.findAll).toHaveBeenCalledTimes(1);
      expect(sut.activeKeyId()).toBe('incoming');
      expect(sut.latestDeactivatedKeyId()).toBe('outgoing');
    });
  });

  describe('latestDeactivatedKeyId', () => {
    it('is null until some key has been retired', async () => {
      const { sut, repository } = createHarness();
      repository.findAll.mockResolvedValue([fakeRow({ deletedAt: null })]);

      await sut.reload();

      expect(sut.latestDeactivatedKeyId()).toBeNull();
    });

    it('names the key whose deletedAt most recently arrived, ignoring one still in the future', async () => {
      const { sut, repository } = createHarness();
      repository.findAll.mockResolvedValue([
        fakeRow({
          id: 'first',
          deletedAt: past(60),
          wrappedKey: wrap('first', Buffer.alloc(32, 1)),
        }),
        fakeRow({
          id: 'second',
          deletedAt: past(5),
          wrappedKey: wrap('second', Buffer.alloc(32, 2)),
        }),
        fakeRow({
          id: 'retiring',
          deletedAt: future(15),
          wrappedKey: wrap('retiring', Buffer.alloc(32, 3)),
        }),
      ]);

      await sut.reload();

      expect(sut.latestDeactivatedKeyId()).toBe('second');
      expect(sut.activeKeyId()).toBe('retiring');
    });
  });

  describe('periodic refresh timer', () => {
    it('reloads on the configured interval', async () => {
      const { sut, repository } = createHarness();

      await sut.onModuleInit();
      const callsAfterInit = repository.findAll.mock.calls.length;

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks(); // let this tick's reload settle and clear reloadInFlight
      expect(repository.findAll.mock.calls.length).toBe(callsAfterInit + 1);

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks();
      expect(repository.findAll.mock.calls.length).toBe(callsAfterInit + 2);
    });

    it('keeps ticking after a reload rejects instead of stopping the timer', async () => {
      const loggerErrorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const { sut, repository } = createHarness();

      await sut.onModuleInit();
      const callsAfterInit = repository.findAll.mock.calls.length;

      repository.findAll.mockRejectedValueOnce(new Error('db unreachable'));

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks(); // let the rejection's .catch()/.finally() clear reloadInFlight
      expect(repository.findAll.mock.calls.length).toBe(callsAfterInit + 1);
      expect(loggerErrorSpy).toHaveBeenCalledTimes(1); // logged, never thrown

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS);
      await flushMicrotasks();
      expect(repository.findAll.mock.calls.length).toBe(callsAfterInit + 2); // still ticking

      loggerErrorSpy.mockRestore();
    });

    it('clears the timer on onModuleDestroy and awaits any in-flight reload', async () => {
      const { sut, repository } = createHarness();

      await sut.onModuleInit();
      const callsAfterInit = repository.findAll.mock.calls.length;

      await sut.onModuleDestroy();

      jest.advanceTimersByTime(DEFAULT_REFRESH_INTERVAL_MS * 5);
      expect(repository.findAll.mock.calls.length).toBe(callsAfterInit); // no further ticks
    });
  });
});
