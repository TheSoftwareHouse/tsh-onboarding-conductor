import { randomBytes } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AppConfig } from '../config/app.config';
import { isEncryptionKeyConfigured, parseEncryptionKey } from '../config/encryption.config';
import {
  DEFAULT_ENCRYPTION_KEY_ROTATION_INTERVAL,
  type EncryptionKeyRotationInterval,
} from './encryption-key-rotation';
import { generateUuidV7 } from '../utils/uuid.util';
import { resolveActiveKeyId, resolveLatestDeactivatedKeyId } from './encryption-key-activation';
import { EncryptionKeysRepository } from './encryption-keys.repository';
import type { EncryptionKeyEntity } from './entity/encryption-key.entity';
import { EncryptionKeyNotConfiguredError } from './errors/encryption-key-not-configured.error';
import { EncryptionKeyNotFoundError } from './errors/encryption-key-not-found.error';
import { EncryptionKeyUnwrapFailedError } from './errors/encryption-key-unwrap-failed.error';
import { EncryptionMasterKeyMismatchError } from './errors/encryption-master-key-mismatch.error';
import { LocalMasterKeyProvider } from './local-master-key.provider';
import type { MasterKeyProvider } from './master-key-provider.port';

/**
 * The in-process view of `encryption_keys`, unwrapped and ready to use. `activeKeyId` names the
 * key `encrypt` must use, or `null` while encryption is off; `keyFor` resolves whichever key an
 * already-stored envelope names, including one this replica has not seen yet; `reload` re-reads
 * the table. Consumed (not replaced) by `AesGcmEncryptionService`, in this same module — this
 * interface is the seam between the two.
 */
export interface EncryptionKeyRing {
  /**
   * The key new writes are encrypted with, or `null` while no key is active — the steady state
   * with encryption turned off, and also the window between an operator turning it on and the
   * new key's `activatedAt` arriving. Resolved on every call from the rows loaded at the last
   * `reload()` against the current time, so a scheduled activation or retirement takes effect at
   * the instant the table names, on every process alike, rather than at each process's next
   * reload; the rows themselves reach this within one `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS`.
   */
  activeKeyId(): string | null;
  /**
   * Reloads the table exactly once on a miss, then throws `EncryptionKeyNotFoundError` if the id
   * is still unknown. Synchronous by design: TypeORM's column transformers — the only place a
   * stored key id is actually resolved — are themselves synchronous, so this cannot await the
   * reload it triggers. A miss instead schedules a reload in the background (deduped so a burst
   * of misses, for example while decrypting a full page of rows, costs one reload rather than
   * one per row) and always throws for its own call; a *later* call for the same id, once that
   * reload has landed, either succeeds or throws again having actually checked the refreshed
   * table. This is what lets a key created on one replica reach another without a restart.
   *
   * A key id that `reload()` did find but could not unwrap with the configured KEK throws
   * `EncryptionKeyUnwrapFailedError` instead, so a caller (and an operator reading the error) can
   * tell "this key never existed" apart from "this key exists but the KEK cannot open it". Such a
   * key was inactive at the reload that excluded it — an *active* key failing to unwrap fails the
   * whole reload instead, see its doc comment — but it need not still be inactive when it is
   * asked for: activation is resolved against the clock, so a key excluded while it was pending
   * reaches its `activatedAt` on its own, and every later reload throws before it can revise that
   * verdict. `encrypt` then meets this error for the key it believes is active, and keeps meeting
   * it until the process is restarted with a KEK that opens the key — which is the fix the message
   * names, since only a KEK that changed under a running deployment produces this at all.
   */
  keyFor(keyId: string): Buffer;
  reload(): Promise<void>;
}

const DATA_KEY_BYTES = 32;

/** Who `encryption_keys.created_by` names for a key the engine mints itself, at boot. */
export const ENGINE_ACTOR_ID = 'engine';

/** What a caller decides about the first data key; the ring supplies its id, material and wrapping. */
export interface NewFirstKey {
  createdBy: string;
  activatedAt: Date;
  rotationInterval: EncryptionKeyRotationInterval | null;
}

/** A freshly generated data key, wrapped under the current master key and ready to store. */
export interface WrappedDataKey {
  id: string;
  wrappedKey: string;
  kekFingerprint: string;
}

/**
 * What `activeKeyId`, `latestDeactivatedKeyId` and `isReencryptionRequested` need off a row —
 * never its wrapped material.
 */
type ActivationRow = Pick<
  EncryptionKeyEntity,
  'id' | 'activatedAt' | 'deletedAt' | 'reencryptRequestedAt'
>;

/**
 * Unwraps every stored key under the master key (`ENCRYPTION_KEY`, through a `MasterKeyProvider`)
 * into an in-process map and keeps it fresh: a full reload at boot, a periodic one every
 * `ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS`, and a deduped one on any miss.
 *
 * Boot (`onModuleInit`) runs in every mode and under one advisory lock, so replicas starting
 * together agree: it re-wraps every row still under `ENCRYPTION_KEY_PREVIOUS` (retired rows
 * included, because stored data can still name them), stamps the master key's fingerprint on rows
 * from before it was recorded, inserts the first data key when none is unretired, and fails if a
 * row ends up under a fingerprint it holds no key for. Only boot fails hard: once running, a
 * reload that cannot unwrap a key a peer minted under another master key keeps the cached
 * material and logs the fingerprint.
 *
 * Besides that boot sequence the ring never writes to the table — `EncryptionAdminService` owns
 * every other change to `encryption_keys` — but it is the one place a master key is used, so
 * `generateWrappedKey` hands the admin service material it can store without knowing how it was
 * sealed.
 */
@Injectable()
export class EncryptionKeyRingService implements EncryptionKeyRing, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EncryptionKeyRingService.name);
  private keys = new Map<string, Buffer>();
  /**
   * Ids `reload()` found in the table but could not unwrap, because they were not the active key
   * at that reload — see `reload()`'s doc comment. Rebuilt from scratch on every `reload()`, so a
   * key that starts unwrapping again (an `ENCRYPTION_KEY` fixed back to what it was) simply stops
   * appearing here rather than needing to be cleared explicitly.
   */
  private unwrappableKeyIds = new Set<string>();
  /**
   * The activation windows of every row as of the last `reload()`. `activeKeyId` and
   * `latestDeactivatedKeyId` resolve against these with the current time on every call, so the
   * grace window `EncryptionAdminService` gives each change closes at exactly `activatedAt` /
   * `deletedAt` — not at whichever later moment this process happens to reload.
   */
  private rows: readonly ActivationRow[] = [];
  private reloadInFlight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** The master key new data keys are wrapped under; built from `ENCRYPTION_KEY`. */
  private readonly current: MasterKeyProvider;
  /** The master key this deployment is rotating away from, or `null` when none is configured. */
  private readonly previous: MasterKeyProvider | null;

  constructor(
    private readonly repository: EncryptionKeysRepository,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {
    const currentKey = this.configService.getOrThrow<string>('ENCRYPTION_KEY');

    if (currentKey.trim().length === 0) {
      throw new EncryptionKeyNotConfiguredError();
    }

    this.current = new LocalMasterKeyProvider(parseEncryptionKey(currentKey));

    const previousKey = this.configService.get('ENCRYPTION_KEY_PREVIOUS', { infer: true });

    this.previous = isEncryptionKeyConfigured(previousKey)
      ? new LocalMasterKeyProvider(parseEncryptionKey(previousKey, 'ENCRYPTION_KEY_PREVIOUS'))
      : null;
  }

  async onModuleInit(): Promise<void> {
    await this.provisionKeys();
    await this.reload();

    // `reload` tolerates a row it cannot unwrap when that row is not the active key, which is what
    // a running process needs; boot is stricter, because a row nothing can read means data nothing
    // can read.
    const [unwrappableKeyId] = this.unwrappableKeyIds;

    if (unwrappableKeyId !== undefined) {
      throw new EncryptionKeyUnwrapFailedError(unwrappableKeyId);
    }

    // `engine` and `engine-worker` run as separate containers (see docker-compose.yml), so the
    // process serving reads is never the one that served the admin request changing the ring.
    // Without this timer a change would only reach a reading process the next time it happened
    // to take a miss — this makes that rare rather than guaranteed. `keyFor`'s on-miss fallback
    // (`scheduleReload`) is the backstop for a process that was down during a refresh window.
    const refreshIntervalMs = this.configService.getOrThrow<number>(
      'ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS',
    );
    this.timer = setInterval(() => this.scheduleReload(), refreshIntervalMs);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    await this.reloadInFlight;
  }

  /**
   * Always `true`: the constructor refuses to build a ring without a master key. Kept only until
   * the sweep, the rotation poller and the admin service stop asking.
   */
  isKeyEncryptionKeyConfigured(): boolean {
    return true;
  }

  activeKeyId(): string | null {
    return resolveActiveKeyId(this.rows, new Date());
  }

  /**
   * The key whose retirement most recently took effect, or `null` if none ever was — the key the
   * sweep is moving rows off while encryption is off, and the resource its `decryption_*` audit
   * rows are filed against. Resolved per call against the current time, like `activeKeyId`.
   */
  latestDeactivatedKeyId(): string | null {
    return resolveLatestDeactivatedKeyId(this.rows, new Date());
  }

  /**
   * Whether an operator has asked for every stored onboarding to be moved onto the active key
   * (migration `0024`). Read per call from the rows of the last `reload()`, like activation, so a
   * request reaches every replica within one refresh interval and the sweep on each of them
   * widens its sources for the same run. `false` while encryption is off: there is no active key
   * to move anything onto, and the request travels on that key's row.
   */
  isReencryptionRequested(): boolean {
    const activeKeyId = resolveActiveKeyId(this.rows, new Date());

    return this.rows.some((row) => row.id === activeKeyId && row.reencryptRequestedAt !== null);
  }

  /**
   * Every key this process can currently decrypt with — unwrapped under the KEK at the last
   * `reload()` — active or not. What the sweep binds into its claim so it never selects a row
   * whose stored value it could not read.
   */
  resolvableKeyIds(): readonly string[] {
    return [...this.keys.keys()];
  }

  keyFor(keyId: string): Buffer {
    const key = this.keys.get(keyId);

    if (key) {
      return key;
    }

    if (this.unwrappableKeyIds.has(keyId)) {
      throw new EncryptionKeyUnwrapFailedError(keyId);
    }

    this.scheduleReload();

    throw new EncryptionKeyNotFoundError(keyId);
  }

  /**
   * Unwraps every stored key with the KEK. Which key is **active** (per `resolveActiveKeyId`) is
   * computed up front, from the rows alone, so it never depends on the unwrap loop below having
   * reached it: if the configured KEK cannot open the active key, the engine cannot actually
   * operate, so that failure propagates and — at boot, where nothing catches it — stops startup.
   * Every other row is either superseded, retired, or still waiting on its `activatedAt` (see
   * `encryption-key-activation.ts`); nothing depends on it this instant, so a row that fails to
   * unwrap here is logged (by id only, never material) and excluded from the ring rather than
   * failing the whole reload. `keyFor` throws the distinct `EncryptionKeyUnwrapFailedError` for
   * an id excluded this way, rather than the generic `EncryptionKeyNotFoundError` it throws for an
   * id the table never had at all.
   *
   * "This instant" is the whole of that guarantee, and it does not extend: a row excluded while
   * pending activation becomes active by the clock alone, and from then on this method throws on
   * every call (the now-active key cannot be unwrapped), so `rows`, `keys` and `unwrappableKeyIds`
   * all stay frozen at the last reload that succeeded. `scheduleReload` swallows that rejection so
   * the timer survives it, leaving the process writing under whichever key it last resolved. Only
   * a KEK changed under a running deployment gets there, and only a restart with the right one
   * leaves it.
   *
   * Time-aware, not merely `deletedAt === null`: `EncryptionAdminService` gives an incoming key a
   * future `activatedAt` and an outgoing key a future `deletedAt`, so the row that holds
   * `deleted_at IS NULL` is not necessarily active yet, and a row whose `deleted_at` is set may
   * still be. That is what gives every replica a full refresh interval to learn of a change before
   * any write depends on it — see the class doc comment on `EncryptionAdminService`. The activation
   * windows themselves are kept (`rows`) so `activeKeyId` can re-resolve them on every call.
   */
  async reload(): Promise<void> {
    const rows = await this.repository.findAll(this.dataSource.manager);
    const activeKeyId = resolveActiveKeyId(rows, new Date());

    const nextKeys = new Map<string, Buffer>();
    const nextUnwrappableKeyIds = new Set<string>();

    for (const row of rows) {
      try {
        nextKeys.set(row.id, await this.current.unwrap(row.wrappedKey, row.id));
      } catch (error) {
        this.logger.warn(
          `Encryption key "${row.id}" (master key fingerprint ${row.kekFingerprint ?? 'unrecorded'}) ` +
            `could not be unwrapped under the configured ENCRYPTION_KEY (fingerprint ` +
            `${this.current.fingerprint}).`,
        );

        // A peer may have rotated the master key or minted a key this process cannot open. A
        // failure on the active key leaves the cached ring in place, because nothing below runs.
        if (row.id === activeKeyId) {
          throw error;
        }

        nextUnwrappableKeyIds.add(row.id);
      }
    }

    this.keys = nextKeys;
    this.unwrappableKeyIds = nextUnwrappableKeyIds;
    this.rows = rows.map(({ id, activatedAt, deletedAt, reencryptRequestedAt }) => ({
      id,
      activatedAt,
      deletedAt,
      reencryptRequestedAt,
    }));
  }

  /**
   * Kicks off a reload if one is not already running, and tracks it in `reloadInFlight` so
   * `onModuleDestroy` can wait for it. Shared by `keyFor`'s on-miss fallback and the periodic
   * timer, so the two never run a reload concurrently. A rejection is logged, never thrown here —
   * a failed reload must never kill the timer, and `keyFor` cannot propagate an async failure
   * from a call it made synchronously.
   */
  private scheduleReload(): void {
    if (this.reloadInFlight) {
      return;
    }

    this.reloadInFlight = this.reload()
      .catch((error: unknown) => {
        this.logger.error('Failed to reload the encryption key ring', error as Error);
      })
      .finally(() => {
        this.reloadInFlight = null;
      });
  }

  /**
   * Generates a new 32-byte data key and wraps it under the current master key (AAD = the new
   * key's own id), without touching the table or the ring. `EncryptionAdminService` persists the
   * result as part of its own transaction and calls `reload()` once that transaction commits.
   * `kekFingerprint` names the master key that wrapped it, so a later boot knows which one to
   * ask.
   */
  async generateWrappedKey(): Promise<WrappedDataKey> {
    const id = generateUuidV7();
    const wrappedKey = await this.current.wrap(randomBytes(DATA_KEY_BYTES), id);

    return { id, wrappedKey, kekFingerprint: this.current.fingerprint };
  }

  /**
   * Stores a new data key as the one `deleted_at IS NULL` row, or does nothing and returns `null`
   * when one already exists. Boot and the admin service's turn-on path both go through here, so a
   * key is minted and recorded the same way whoever asks.
   */
  async insertFirstKey(manager: EntityManager, key: NewFirstKey): Promise<string | null> {
    if ((await this.repository.findActive(manager)) !== null) {
      return null;
    }

    const { id, wrappedKey, kekFingerprint } = await this.generateWrappedKey();

    await this.repository.insert(manager, { id, wrappedKey, kekFingerprint, ...key });

    return id;
  }

  /**
   * The write half of boot, in one transaction under an advisory lock so every replica starting at
   * once sees the work done by the first. Any failure rolls the whole thing back: a deployment
   * missing a master key is left exactly as it was.
   */
  private async provisionKeys(): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.repository.lockKeyProvisioning(manager);

      const rows = await this.repository.findAll(manager);

      await this.rewrapFromPreviousKey(manager, rows);
      await this.stampUnrecordedFingerprints(manager, rows);
      this.assertEveryRowUnderCurrentKey(rows);

      await this.insertFirstKey(manager, {
        createdBy: ENGINE_ACTOR_ID,
        activatedAt: new Date(),
        rotationInterval: DEFAULT_ENCRYPTION_KEY_ROTATION_INTERVAL,
      });
    });
  }

  /** Moves every row wrapped under `ENCRYPTION_KEY_PREVIOUS` — retired ones too — onto the current key. */
  private async rewrapFromPreviousKey(
    manager: EntityManager,
    rows: EncryptionKeyEntity[],
  ): Promise<void> {
    const previous = this.previous;

    if (previous === null) {
      return;
    }

    for (const row of rows.filter(
      (candidate) => candidate.kekFingerprint === previous.fingerprint,
    )) {
      await this.rewrapUnderCurrentKey(manager, row, previous);
    }
  }

  private async rewrapUnderCurrentKey(
    manager: EntityManager,
    row: EncryptionKeyEntity,
    from: MasterKeyProvider,
  ): Promise<void> {
    const dataKey = await from.unwrap(row.wrappedKey, row.id);

    row.wrappedKey = await this.current.wrap(dataKey, row.id);
    row.kekFingerprint = this.current.fingerprint;
    await this.repository.updateWrapping(manager, row.id, row.wrappedKey, row.kekFingerprint);
  }

  /**
   * Rows written before the fingerprint column existed carry none. The ones the current key opens
   * are stamped. One it does not open is tried with the previous key, which covers an upgrade and a
   * master-key rotation in the same restart, and re-wrapped under the current one. A row neither
   * opens stays unrecorded and fails the check that follows.
   */
  private async stampUnrecordedFingerprints(
    manager: EntityManager,
    rows: EncryptionKeyEntity[],
  ): Promise<void> {
    for (const row of rows.filter((candidate) => candidate.kekFingerprint === null)) {
      if (await this.opens(this.current, row)) {
        row.kekFingerprint = this.current.fingerprint;
        await this.repository.updateWrapping(manager, row.id, row.wrappedKey, row.kekFingerprint);
      } else if (this.previous !== null && (await this.opens(this.previous, row))) {
        await this.rewrapUnderCurrentKey(manager, row, this.previous);
      }
    }
  }

  private async opens(provider: MasterKeyProvider, row: EncryptionKeyEntity): Promise<boolean> {
    try {
      await provider.unwrap(row.wrappedKey, row.id);

      return true;
    } catch {
      return false;
    }
  }

  private assertEveryRowUnderCurrentKey(rows: readonly EncryptionKeyEntity[]): void {
    const stray = rows.find((row) => row.kekFingerprint !== this.current.fingerprint);

    if (stray) {
      throw new EncryptionMasterKeyMismatchError(stray.id, stray.kekFingerprint);
    }
  }
}
