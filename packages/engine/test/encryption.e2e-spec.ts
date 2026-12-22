import { createHash, randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { AppMode } from '../src/config/app.config';
import { CustomerEntity } from '../src/customers/entity/customer.entity';
import { parseEncryptionKey } from '../src/config/encryption.config';
import { EncryptionKeyRingService } from '../src/encryption/encryption-key-ring.service';
import { EncryptionKeysRepository } from '../src/encryption/encryption-keys.repository';
import { LocalMasterKeyProvider } from '../src/encryption/local-master-key.provider';
import { OnboardingEntity } from '../src/onboardings/entity/onboarding.entity';
import { WebhookOutboxStatus } from '../src/webhook/entity/webhook-outbox.entity';
import {
  BASE_WORKFLOW_AGREEMENT_KEY,
  BASE_WORKFLOW_AGREEMENT_TYPE,
  ensureAgreementPublished,
} from './agreements.support';
import { startE2eServer } from './e2e-server';

// Genuinely per-test configuration, captured so whatever `.env` had — including "unset" — is
// restored once this file is done, leaving nothing behind for a spec that runs after it in the
// same `--runInBand` process.
const ORIGINAL_MODE = process.env.MODE;
const ORIGINAL_KEY_RING_REFRESH_INTERVAL_MS = process.env.ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS;
const ORIGINAL_SWEEP_POLL_INTERVAL_MS = process.env.ENCRYPTION_SWEEP_POLL_INTERVAL_MS;
const ORIGINAL_KEY_ROTATION_CHECK_INTERVAL_MS =
  process.env.ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS;

// `test/setup-e2e-env.cjs` sets `MODE=api-only` for every suite, and `stack:integration:up` (what
// `pnpm test:e2e` brings up) deliberately runs `engine` without `engine-worker` — so with no
// override here, nothing anywhere would ever run `EncryptionSweepService` and this scenario could
// never pass. `MODE=all` starts the sweep in this same in-process app that also serves the admin
// requests this suite makes. Set before the first import of `AppModule`, which reads it through
// `ConfigModule.forRoot()` at import time; `openApp` below still sets it per app, the way
// `webhook-outbox-queue.e2e-spec.ts` does, because the parking step opens an api-only app first.
process.env.MODE = AppMode.ALL;
// The two intervals the ring and the sweep read, at their documented minimums (`app.config.ts`):
// at the production defaults (15000ms, 5000ms) every step below is tens of seconds, not seconds.
process.env.ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS = '1000';
process.env.ENCRYPTION_SWEEP_POLL_INTERVAL_MS = '500';
// How often the engine asks whether the stored rotation schedule has come due, at its documented
// minimum: at the production default (60s) the scheduled-rotation scenario below would spend a
// minute waiting. The schedule it acts on is still a real one — 48h against a key this suite
// backdates — rather than an interval shortened past what the API offers.
process.env.ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS = '1000';

/** Long enough for several rotation checks to have run and found nothing to do. */
const ROTATION_CHECKS_WINDOW_MS = 4000;

/**
 * The two other master keys this suite boots with, deterministic and obviously test-only. The
 * shipped development key is whatever `.env` carries and is read from the booted engine. The
 * master-key scenario wraps every data key in the shared Compose database under `SECOND`, so a run
 * that dies mid-way must be recoverable by the next one: `beforeAll` and `afterAll` both boot with
 * `SECOND` as `ENCRYPTION_KEY_PREVIOUS`, which re-wraps anything still under it and touches nothing
 * else.
 */
const SECOND_MASTER_KEY = createHash('sha256')
  .update('tsh-onboarding-conductor e2e second master key')
  .digest('base64');
const UNRELATED_MASTER_KEY = createHash('sha256')
  .update('tsh-onboarding-conductor e2e unrelated master key')
  .digest('base64');

const fingerprintOf = (masterKey: string): string =>
  new LocalMasterKeyProvider(parseEncryptionKey(masterKey)).fingerprint;

/** The master-key settings one boot overrides; a name left out is read from `.env` as usual. */
type MasterKeyOverrides = {
  ENCRYPTION_KEY?: string;
  ENCRYPTION_KEY_PREVIOUS?: string;
};

/** What `GET /v1/admin/encryption` answers with, as far as this suite reads it. */
type EncryptionStateResponse = {
  keys: Array<{
    id: string;
    deletedAt: string | null;
    active: boolean;
    pendingActivation: boolean;
  }>;
  rotation: { interval: string | null; nextRotationAt: string | null };
  progress: { pending: number; total: number };
  reencrypting: boolean;
};

/** How long any one background step may take before this suite calls it a failure. */
const SWEEP_TIMEOUT_MS = 60000;
const SWEEP_POLL_INTERVAL_MS = 500;
const TEST_TIMEOUT_MS = SWEEP_TIMEOUT_MS * 4;
const ENVELOPE_MARKER = '__tsh_enc';

/** The document expiries the sweep scenario seeds in plaintext, one of each shape (ADR 0070). */
const ONBOARDING_DOCUMENT_EXPIRY = { expiresAt: '2031-05-31' };
const CUSTOMER_DOCUMENT_EXPIRY = { termless: true } as const;

/** The data a seeded customer keeps, in plaintext, until the sweep seals it (ADR 0072). */
const CUSTOMER_KEPT_DATA = { favouriteColour: 'teal' };

/** The organization a seeded customer belongs to: the default one, provisioned at boot. */
const DEFAULT_ORGANIZATION_ID = `(SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1)`;

/**
 * Proves the encryption feature end to end against the real Compose Postgres, through the admin
 * API an operator actually uses. Encryption is mandatory: boot provisions one active data key under
 * the master key (`ENCRYPTION_KEY`), the sweep encrypts every plaintext row of `onboardings`,
 * `customers` and `audit_log` that raw SQL puts there, a re-encryption request moves every table
 * onto the active key — including a row only one of whose columns is still on an old key — and
 * rotating moves nothing by itself, with `PATCH /v1/admin/encryption` gone. The master
 * key itself is rotated with a boot under `ENCRYPTION_KEY_PREVIOUS`, a boot under the new key alone
 * reads every row, and a boot under an unrelated key fails naming the fingerprint it could not
 * open. Nothing here mocks TypeORM or the sweep's SQL: raw `SELECT`s read exactly what Postgres
 * holds, so a regression in the transformer, the claim predicates or the sweep's write path fails
 * this spec rather than passing it.
 *
 * Also proves, against the live database rather than a simulation of its semantics, that
 * `uq_encryption_keys_active` really is enforced by Postgres.
 *
 * Every onboarding and audit row this spec writes is scoped to this run (a fresh uuid) and cleaned
 * up in `afterAll`. Key rows are never deleted: stored data names them, and every suite reads that
 * data under the shipped key. The master-key scenario ends by rotating back to the shipped key.
 *
 * Requires the local stack (`pnpm test:e2e` / `pnpm stack:integration:up`).
 */
describe('Data encryption (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let shippedMasterKey: string | undefined;

  const createdOnboardingIds: string[] = [];
  const createdAuditIds: string[] = [];
  const createdCustomerIds: string[] = [];

  /** The rows the sweep scenario seeds in plaintext, which later scenarios read back. */
  let seeded:
    | {
        onboardingId: string;
        email: string;
        auditId: string;
        auditMetadata: Record<string, unknown>;
        customerId: string;
      }
    | undefined;

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const getShippedMasterKey = (): string => {
    if (shippedMasterKey === undefined) {
      throw new Error('No app has booted yet, so the shipped master key is unknown');
    }

    return shippedMasterKey;
  };

  const getSeeded = (): NonNullable<typeof seeded> => {
    if (!seeded) {
      throw new Error('The sweep scenario did not seed its rows');
    }

    return seeded;
  };

  const dataSource = (): DataSource => getApp().get(DataSource);
  const http = () => request(getApp().getHttpServer());

  /**
   * Boots the whole engine. `overrides` reaches the key ring only: config is read when the ring is
   * constructed, which happens while the module compiles, so a value set on `ConfigService`
   * afterwards — the way other suites override per boot — is too late for it. The ring gets a
   * config view that answers the overridden names itself and defers the rest to the real one.
   * A boot that throws (`app.init()` rejecting) closes what it opened and leaves `app` unset.
   */
  const openApp = async (mode: AppMode, overrides: MasterKeyOverrides = {}): Promise<void> => {
    process.env.MODE = mode;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EncryptionKeyRingService)
      .useFactory({
        inject: [EncryptionKeysRepository, DataSource, ConfigService],
        factory: (
          repository: EncryptionKeysRepository,
          source: DataSource,
          config: ConfigService,
        ) => {
          shippedMasterKey ??= config.getOrThrow<string>('ENCRYPTION_KEY');

          const read = (name: string, fallback: () => unknown): unknown =>
            name in overrides ? overrides[name as keyof MasterKeyOverrides] : fallback();
          const scopedConfig = {
            get: (name: string, ...rest: unknown[]) =>
              read(name, () => (config.get as (...args: unknown[]) => unknown)(name, ...rest)),
            getOrThrow: (name: string, ...rest: unknown[]) =>
              read(name, () =>
                (config.getOrThrow as (...args: unknown[]) => unknown).call(config, name, ...rest),
              ),
          } as unknown as ConstructorParameters<typeof EncryptionKeyRingService>[2];

          return new EncryptionKeyRingService(repository, source, scopedConfig);
        },
      })
      .compile();
    moduleFixture.get(ConfigService).set('MODE', mode);

    const candidate = moduleFixture.createNestApplication<NestExpressApplication>();
    candidate.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

    try {
      await startE2eServer(candidate);
    } catch (error) {
      await candidate.close().catch(() => undefined);
      throw error;
    }

    app = candidate;
  };

  const closeApp = async (): Promise<void> => {
    if (app) {
      await app.close();
      app = undefined;
    }
  };

  const waitUntil = async (condition: () => Promise<boolean>, what: string): Promise<void> => {
    const deadline = Date.now() + SWEEP_TIMEOUT_MS;

    while (Date.now() < deadline) {
      if (await condition()) {
        return;
      }

      await new Promise<void>((resolve) => setTimeout(resolve, SWEEP_POLL_INTERVAL_MS));
    }

    throw new Error(`Timed out after ${SWEEP_TIMEOUT_MS}ms waiting for ${what}`);
  };

  /** Bypasses every TypeORM transformer: raw SQL sees exactly what Postgres holds. */
  const readRawContext = async (onboardingId: string): Promise<Record<string, unknown>> => {
    const rows = await dataSource().query<Array<{ context: Record<string, unknown> }>>(
      'SELECT context FROM onboardings WHERE id = $1',
      [onboardingId],
    );
    expect(rows).toHaveLength(1);

    return rows[0].context;
  };

  const readRawAuditPayload = async (
    auditId: string,
  ): Promise<{
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    metadata: Record<string, unknown>;
  }> => {
    const rows = await dataSource().query<
      Array<{
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        metadata: Record<string, unknown>;
      }>
    >('SELECT before, after, metadata FROM audit_log WHERE id = $1', [auditId]);
    expect(rows).toHaveLength(1);

    return rows[0];
  };

  const readRawOnboardingDocumentExpiry = async (
    onboardingId: string,
  ): Promise<Record<string, unknown> | null> => {
    const rows = await dataSource().query<
      Array<{ document_expiry: Record<string, unknown> | null }>
    >('SELECT document_expiry FROM onboardings WHERE id = $1', [onboardingId]);
    expect(rows).toHaveLength(1);

    return rows[0].document_expiry;
  };

  const readRawCustomerDocumentExpiry = async (
    customerId: string,
  ): Promise<Record<string, unknown> | null> => {
    const rows = await dataSource().query<
      Array<{ document_expiry: Record<string, unknown> | null }>
    >('SELECT document_expiry FROM customers WHERE id = $1', [customerId]);
    expect(rows).toHaveLength(1);

    return rows[0].document_expiry;
  };

  const readRawCustomerKeptData = async (
    customerId: string,
  ): Promise<Record<string, unknown> | null> => {
    const rows = await dataSource().query<Array<{ kept_data: Record<string, unknown> | null }>>(
      'SELECT kept_data FROM customers WHERE id = $1',
      [customerId],
    );
    expect(rows).toHaveLength(1);

    return rows[0].kept_data;
  };

  const readRawUpdatedAt = async (onboardingId: string): Promise<string> => {
    const rows = await dataSource().query<Array<{ updated_at: Date }>>(
      'SELECT updated_at FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return new Date(rows[0].updated_at).toISOString();
  };

  const readKekFingerprints = async (): Promise<string[]> => {
    const rows = await dataSource().query<Array<{ kek_fingerprint: string | null }>>(
      'SELECT DISTINCT kek_fingerprint FROM encryption_keys ORDER BY kek_fingerprint',
    );

    return rows.map((row) => row.kek_fingerprint ?? '<unrecorded>');
  };

  const isEnvelope = (value: Record<string, unknown> | null): boolean =>
    value !== null && ENVELOPE_MARKER in value;

  const expectEnvelope = (value: Record<string, unknown>, keyId: string): void => {
    expect(Object.keys(value).sort()).toEqual([ENVELOPE_MARKER, 'd', 'k']);
    expect(value.k).toBe(keyId);
    expect(typeof value.d).toBe('string');
  };

  /** The key an operator's next change acts on: the one that has not been retired, if any. */
  const findTargetKeyId = (state: EncryptionStateResponse): string | null =>
    state.keys.find((key) => key.deletedAt === null)?.id ?? null;

  const readState = async (): Promise<EncryptionStateResponse> => {
    const response = await http().get('/v1/admin/encryption').expect(200);

    return response.body as EncryptionStateResponse;
  };

  /** The unretired key, once it has activated: what new writes are sealed under. */
  const readActiveKeyId = async (): Promise<string> => {
    const state = await readState();
    const target = state.keys.find((key) => key.deletedAt === null);

    expect(target).toMatchObject({ active: true, pendingActivation: false });

    return (target as { id: string }).id;
  };

  beforeAll(async () => {
    // This suite runs the engine in a worker role, and the outbox worker polls the whole outbox
    // rather than the rows this suite created — see `.claude/rules/testing.md`. Park what earlier
    // suites left pending past the end of the run, through a plain api-only app, before the
    // worker-role app opens. That app also recovers a database a previous run of this suite left
    // wrapped under `SECOND_MASTER_KEY`.
    await openApp(AppMode.API_ONLY, { ENCRYPTION_KEY_PREVIOUS: SECOND_MASTER_KEY });
    await dataSource().query(
      `UPDATE client_webhook_outbox
          SET next_delivery_at = NOW() + INTERVAL '1 day'
        WHERE status = $1
          AND next_delivery_at <= NOW()`,
      [WebhookOutboxStatus.PENDING],
    );
    await closeApp();

    await openApp(AppMode.ALL);

    // `base` links the `base-terms` family as pending on start; a family with nothing published
    // refuses the start entirely, so this is a prerequisite of the first `POST /v1/onboardings`.
    await ensureAgreementPublished(
      getApp(),
      BASE_WORKFLOW_AGREEMENT_KEY,
      BASE_WORKFLOW_AGREEMENT_TYPE,
    );
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    let cleanupFailure: unknown;

    try {
      // A scenario that failed between boots leaves no app and possibly a database wrapped under
      // the second master key; every other suite reads it under the shipped one.
      if (!app && shippedMasterKey !== undefined) {
        await openApp(AppMode.API_ONLY, { ENCRYPTION_KEY_PREVIOUS: SECOND_MASTER_KEY });
      }

      if (app) {
        if (createdOnboardingIds.length > 0) {
          await dataSource().query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [
            createdOnboardingIds,
          ]);
        }

        if (createdAuditIds.length > 0) {
          await dataSource().query('DELETE FROM audit_log WHERE id = ANY($1::uuid[])', [
            createdAuditIds,
          ]);
        }

        if (createdCustomerIds.length > 0) {
          await dataSource().query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [
            createdCustomerIds,
          ]);
        }
      }
    } catch (error) {
      cleanupFailure = error;
    } finally {
      await closeApp();
    }

    for (const [name, original] of [
      ['MODE', ORIGINAL_MODE],
      ['ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS', ORIGINAL_KEY_RING_REFRESH_INTERVAL_MS],
      ['ENCRYPTION_SWEEP_POLL_INTERVAL_MS', ORIGINAL_SWEEP_POLL_INTERVAL_MS],
      ['ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS', ORIGINAL_KEY_ROTATION_CHECK_INTERVAL_MS],
    ] as const) {
      if (original === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = original;
      }
    }

    if (cleanupFailure !== undefined) {
      throw cleanupFailure;
    }
  }, TEST_TIMEOUT_MS);

  const startOnboarding = async (email: string): Promise<string> => {
    const startResponse = await http()
      .post('/v1/onboardings')
      .send({ workflowId: 'base' })
      .expect(201);
    const onboardingId = startResponse.body.onboardingId as string;
    createdOnboardingIds.push(onboardingId);

    await http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .send({ email })
      .expect((response) => expect([200, 201]).toContain(response.status));

    return onboardingId;
  };

  it('provisions exactly one active data key at boot and reports no on/off switch', async () => {
    const response = await http().get('/v1/admin/encryption').expect(200);
    const state = response.body as EncryptionStateResponse;

    expect(Object.keys(response.body).sort()).toEqual([
      'keys',
      'progress',
      'reencrypting',
      'rotation',
    ]);
    expect(state.keys.filter((key) => key.deletedAt === null)).toHaveLength(1);
    expect(state.keys.find((key) => key.deletedAt === null)).toMatchObject({
      active: true,
      pendingActivation: false,
    });
    expect(await readKekFingerprints()).toEqual([fingerprintOf(getShippedMasterKey())]);
  });

  it('no longer offers PATCH /v1/admin/encryption', async () => {
    await http().patch('/v1/admin/encryption').send({ enabled: true }).expect(404);
    await http().patch('/v1/admin/encryption').send({ enabled: false }).expect(404);
  });

  it(
    'encrypts a new write, then sweeps plaintext onboardings, customers and audit_log rows inserted with raw SQL',
    async () => {
      const activeKeyId = await readActiveKeyId();

      // A write through the API is sealed on the way in.
      const email = `encryption-e2e-stored-${randomUUID()}@example.com`;
      const onboardingId = await startOnboarding(email);
      expectEnvelope(await readRawContext(onboardingId), activeKeyId);
      // An onboarding with no KYC verdict holds no expiry, and a NULL is never sealed.
      expect(await readRawOnboardingDocumentExpiry(onboardingId)).toBeNull();

      // Put plaintext back in every table, the way rows from before encryption was mandatory — or
      // a restored backup — look. `updated_at` is read after this write: the sweep must not move it.
      // Both of the onboarding's encrypted columns are plaintext (ADR 0070).
      await dataSource().query(
        'UPDATE onboardings SET context = $2::jsonb, document_expiry = $3::jsonb WHERE id = $1',
        [onboardingId, JSON.stringify({ email }), JSON.stringify(ONBOARDING_DOCUMENT_EXPIRY)],
      );
      expect(await readRawContext(onboardingId)).toEqual({ email });
      expect(await readRawOnboardingDocumentExpiry(onboardingId)).toEqual(
        ONBOARDING_DOCUMENT_EXPIRY,
      );
      const updatedAtBefore = await readRawUpdatedAt(onboardingId);

      // One customer with a plaintext expiry and plaintext kept data, which the sweep must seal,
      // and one with neither, which it must leave NULL and never count as pending.
      const customerId = randomUUID();
      const unknownExpiryCustomerId = randomUUID();
      createdCustomerIds.push(customerId, unknownExpiryCustomerId);
      await dataSource().query(
        `INSERT INTO customers (id, organization_id, external_id, document_expiry, kept_data)
         VALUES ($1, ${DEFAULT_ORGANIZATION_ID}, $2, $3::jsonb, $4::jsonb),
                ($5, ${DEFAULT_ORGANIZATION_ID}, $6, NULL, NULL)`,
        [
          customerId,
          `encryption-e2e-${customerId}`,
          JSON.stringify(CUSTOMER_DOCUMENT_EXPIRY),
          JSON.stringify(CUSTOMER_KEPT_DATA),
          unknownExpiryCustomerId,
          `encryption-e2e-${unknownExpiryCustomerId}`,
        ],
      );
      expect(await readRawCustomerDocumentExpiry(customerId)).toEqual(CUSTOMER_DOCUMENT_EXPIRY);
      expect(await readRawCustomerKeptData(customerId)).toEqual(CUSTOMER_KEPT_DATA);

      const auditId = randomUUID();
      const auditMetadata = { note: `encryption-e2e-${randomUUID()}` };
      const auditBefore = { status: 'awaiting_user' };
      const auditAfter = { status: 'completed' };
      createdAuditIds.push(auditId);
      await dataSource().query(
        `INSERT INTO audit_log
           (id, occurred_at, actor_type, actor_id, action, resource_type, resource_id,
            before, after, metadata)
         VALUES ($1, now(), 'system', 'encryption-e2e', 'onboarding.started', 'onboarding', $2,
                 $3::jsonb, $4::jsonb, $5::jsonb)`,
        [
          auditId,
          onboardingId,
          JSON.stringify(auditBefore),
          JSON.stringify(auditAfter),
          JSON.stringify(auditMetadata),
        ],
      );
      expect(await readRawAuditPayload(auditId)).toEqual({
        before: auditBefore,
        after: auditAfter,
        metadata: auditMetadata,
      });

      await waitUntil(async () => {
        const context = await readRawContext(onboardingId);
        const onboardingExpiry = await readRawOnboardingDocumentExpiry(onboardingId);
        const customerExpiry = await readRawCustomerDocumentExpiry(customerId);
        const customerKeptData = await readRawCustomerKeptData(customerId);
        const payload = await readRawAuditPayload(auditId);

        return (
          isEnvelope(context) &&
          isEnvelope(onboardingExpiry) &&
          isEnvelope(customerExpiry) &&
          isEnvelope(customerKeptData) &&
          isEnvelope(payload.before) &&
          isEnvelope(payload.after) &&
          isEnvelope(payload.metadata)
        );
      }, 'the sweep to encrypt every plaintext row');

      expectEnvelope(await readRawContext(onboardingId), activeKeyId);
      expect(JSON.stringify(await readRawContext(onboardingId))).not.toContain(email);
      expect(await readRawUpdatedAt(onboardingId)).toBe(updatedAtBefore);

      const sealedOnboardingExpiry = await readRawOnboardingDocumentExpiry(onboardingId);
      expectEnvelope(sealedOnboardingExpiry as Record<string, unknown>, activeKeyId);
      expect(JSON.stringify(sealedOnboardingExpiry)).not.toContain(
        ONBOARDING_DOCUMENT_EXPIRY.expiresAt,
      );
      expectEnvelope(
        (await readRawCustomerDocumentExpiry(customerId)) as Record<string, unknown>,
        activeKeyId,
      );
      const sealedKeptData = await readRawCustomerKeptData(customerId);
      expectEnvelope(sealedKeptData as Record<string, unknown>, activeKeyId);
      expect(JSON.stringify(sealedKeptData)).not.toContain(CUSTOMER_KEPT_DATA.favouriteColour);
      expect(await readRawCustomerDocumentExpiry(unknownExpiryCustomerId)).toBeNull();
      expect(await readRawCustomerKeptData(unknownExpiryCustomerId)).toBeNull();

      const payload = await readRawAuditPayload(auditId);
      expectEnvelope(payload.before as Record<string, unknown>, activeKeyId);
      expectEnvelope(payload.after as Record<string, unknown>, activeKeyId);
      expectEnvelope(payload.metadata, activeKeyId);
      expect(JSON.stringify(payload)).not.toContain(auditMetadata.note);

      // Every row reads back through its entity, which is what every API read goes through.
      const stored = await dataSource().getRepository(OnboardingEntity).findOneByOrFail({
        id: onboardingId,
      });
      expect(stored.context).toEqual({ email });
      expect(stored.documentExpiry).toEqual(ONBOARDING_DOCUMENT_EXPIRY);
      const customer = await dataSource().getRepository(CustomerEntity).findOneByOrFail({
        id: customerId,
      });
      expect(customer.documentExpiry).toEqual(CUSTOMER_DOCUMENT_EXPIRY);
      expect(customer.keptData).toEqual(CUSTOMER_KEPT_DATA);
      const audit = await dataSource().getRepository(AuditLogEntity).findOneByOrFail({
        id: auditId,
      });
      expect(audit).toMatchObject({
        before: auditBefore,
        after: auditAfter,
        metadata: auditMetadata,
      });

      // Draining to zero with the all-NULL customer present shows a NULL column is never
      // pending. If it were, the sweep would rewrite it as NULL again and it would stay pending
      // forever.
      await waitUntil(
        async () => (await readState()).progress.pending === 0,
        'the sweep to catch up',
      );

      // `total` counts a customer only when they hold an expiry or kept data, and a signing secret
      // only when it holds a current or previous secret. Both counts come from one
      // snapshot, so writes that land meanwhile cannot skew the comparison.
      await dataSource().transaction('REPEATABLE READ', async (manager) => {
        const { total } = await getApp()
          .get(EncryptionKeysRepository)
          .countSweepStatus(manager, activeKeyId);
        const [counts] = await manager.query<
          Array<{
            onboardings: string;
            audit_rows: string;
            customers_with_data: string;
            signing_secrets_with_data: string;
          }>
        >(
          `SELECT (SELECT count(*) FROM onboardings) AS onboardings,
                  (SELECT count(*) FROM audit_log) AS audit_rows,
                  (SELECT count(*) FROM customers
                    WHERE document_expiry IS NOT NULL OR kept_data IS NOT NULL)
                    AS customers_with_data,
                  (SELECT count(*) FROM organization_signing_secrets
                    WHERE secret IS NOT NULL OR previous_secret IS NOT NULL)
                    AS signing_secrets_with_data`,
        );

        expect(total).toBe(
          Number(counts.onboardings) +
            Number(counts.audit_rows) +
            Number(counts.customers_with_data) +
            Number(counts.signing_secrets_with_data),
        );
      });

      seeded = { onboardingId, email, auditId, auditMetadata, customerId };
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rotates onto a new key without moving stored rows, then re-encrypts every table onto it on request',
    async () => {
      const { onboardingId, email, auditId, auditMetadata, customerId } = getSeeded();
      const firstKeyId = await readActiveKeyId();
      expectEnvelope(await readRawContext(onboardingId), firstKeyId);

      // Rotation: the new key is pending, the old one stays active until the threshold.
      const rotateResponse = await http().post('/v1/admin/encryption/keys').send({}).expect(201);
      const secondKeyId = rotateResponse.body.id as string;
      expect(secondKeyId).not.toBe(firstKeyId);
      await waitUntil(
        async () => findTargetKeyId(await readState()) === secondKeyId,
        'the rotated key to be the unretired one',
      );
      await waitUntil(
        async () => (await readState()).keys.find((key) => key.id === secondKeyId)?.active === true,
        'the rotated key to activate',
      );

      // Rotation is lazy (record 0026): nothing moved, in either table, and nothing is pending.
      expectEnvelope(await readRawContext(onboardingId), firstKeyId);
      expectEnvelope((await readRawAuditPayload(auditId)).metadata, firstKeyId);
      expectEnvelope(
        (await readRawOnboardingDocumentExpiry(onboardingId)) as Record<string, unknown>,
        firstKeyId,
      );
      expectEnvelope(
        (await readRawCustomerDocumentExpiry(customerId)) as Record<string, unknown>,
        firstKeyId,
      );
      expectEnvelope(
        (await readRawCustomerKeptData(customerId)) as Record<string, unknown>,
        firstKeyId,
      );
      expect((await readState()).progress.pending).toBe(0);

      // A write that changes only `context` re-seals that column under the new key and leaves
      // `document_expiry` sealed under the first one: the split the sweep's second marker column
      // exists for. Retried until this process's key ring has picked the new key up.
      await waitUntil(async () => {
        await dataSource()
          .getRepository(OnboardingEntity)
          .update({ id: onboardingId }, { context: { email } });

        return (await readRawContext(onboardingId)).k === secondKeyId;
      }, 'a context write to be sealed under the rotated key');
      expectEnvelope(
        (await readRawOnboardingDocumentExpiry(onboardingId)) as Record<string, unknown>,
        firstKeyId,
      );

      // The same split on a customer: a write that changes only `document_expiry` leaves
      // `kept_data` on the first key.
      await waitUntil(async () => {
        await dataSource()
          .getRepository(CustomerEntity)
          .update({ id: customerId }, { documentExpiry: CUSTOMER_DOCUMENT_EXPIRY });

        return (await readRawCustomerDocumentExpiry(customerId))?.k === secondKeyId;
      }, 'a document expiry write to be sealed under the rotated key');
      expectEnvelope(
        (await readRawCustomerKeptData(customerId)) as Record<string, unknown>,
        firstKeyId,
      );
      // Rotation is lazy, so a column on a superseded key is not pending until a re-encryption.
      expect((await readState()).progress.pending).toBe(0);

      // The request is recorded, widens `pending` to every row off the active key, and is
      // idempotent.
      const requested = await http().post('/v1/admin/encryption/reencryption').expect(200);
      expect(requested.body.reencrypting).toBe(true);
      await http().post('/v1/admin/encryption/reencryption').expect(200);

      // The onboarding is claimed through `document_expiry` alone: its `context` is already on
      // the new key. The customer is claimed through `kept_data` alone, for the same reason.
      await waitUntil(async () => {
        const context = await readRawContext(onboardingId);
        const onboardingExpiry = await readRawOnboardingDocumentExpiry(onboardingId);
        const customerExpiry = await readRawCustomerDocumentExpiry(customerId);
        const customerKeptData = await readRawCustomerKeptData(customerId);
        const { before, after, metadata } = await readRawAuditPayload(auditId);

        return [
          context,
          onboardingExpiry,
          customerExpiry,
          customerKeptData,
          before,
          after,
          metadata,
        ].every((value) => value?.k === secondKeyId);
      }, 'the sweep to move every table onto the new key');
      await waitUntil(async () => {
        const state = await readState();

        return state.progress.pending === 0 && !state.reencrypting;
      }, 'the re-encryption to complete');

      // Moved, not lost: every row still reads back whole.
      const stored = await dataSource().getRepository(OnboardingEntity).findOneByOrFail({
        id: onboardingId,
      });
      expect(stored.context).toEqual({ email });
      expect(stored.documentExpiry).toEqual(ONBOARDING_DOCUMENT_EXPIRY);
      const customer = await dataSource().getRepository(CustomerEntity).findOneByOrFail({
        id: customerId,
      });
      expect(customer.documentExpiry).toEqual(CUSTOMER_DOCUMENT_EXPIRY);
      expect(customer.keptData).toEqual(CUSTOMER_KEPT_DATA);
      const audit = await dataSource().getRepository(AuditLogEntity).findOneByOrFail({
        id: auditId,
      });
      expect(audit.metadata).toEqual(auditMetadata);

      const actions = await dataSource().query<Array<{ action: string }>>(
        `SELECT action FROM audit_log
          WHERE resource_type = 'encryption_key' AND resource_id = ANY($1::text[])`,
        [[firstKeyId, secondKeyId]],
      );
      expect(actions.map((row) => row.action)).toEqual(
        expect.arrayContaining(['encryption.key_added', 'encryption.reencryption_requested']),
      );
      expect(actions.map((row) => row.action)).not.toContain('encryption.reencryption_failed');
    },
    TEST_TIMEOUT_MS,
  );

  it('rejects a second row naming deleted_at IS NULL with a unique violation, in Postgres itself', async () => {
    // A row of this suite's own is what would hold `deleted_at IS NULL`, so retire nothing: the
    // placeholder cannot be inserted while the real unretired key exists, which is the point.
    await expect(
      dataSource().query(
        `INSERT INTO encryption_keys (id, wrapped_key, activated_at, deleted_at)
         VALUES (gen_random_uuid(), 'not-a-real-wrapped-key', now() + INTERVAL '1 hour', NULL)`,
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'uq_encryption_keys_active',
    });
  });

  it(
    'rotates on its own once an interval the operator chose has elapsed',
    async () => {
      // The schedule in force when this scenario began, restored at the end: the key this scenario
      // leaves active carries whatever was last chosen, and a 48-hour cadence must not outlive it.
      const startState = await readState();
      const originalInterval = startState.rotation.interval;
      const firstKeyId = findTargetKeyId(startState);
      expect(firstKeyId).not.toBeNull();

      try {
        // 1. The operator chooses 48 hours. Idempotent, and reported as the next instant.
        const scheduleResponse = await http()
          .patch('/v1/admin/encryption/rotation')
          .send({ interval: '48h' })
          .expect(200);
        expect(scheduleResponse.body.rotation.interval).toBe('48h');
        await http().patch('/v1/admin/encryption/rotation').send({ interval: '48h' }).expect(200);

        // 2. Make that schedule due the only way a 48-hour one can be made due in a test: age the
        //    key itself, exactly as the passage of time would. The schedule is read from the row.
        await dataSource().query(
          `UPDATE encryption_keys SET created_at = now() - INTERVAL '3 days' WHERE id = $1`,
          [firstKeyId],
        );

        // 3. Nothing else is asked for: the engine's own scheduler rotates the key, and the new
        //    one carries the same schedule forward with its countdown restarted from its creation.
        await waitUntil(async () => {
          const targetKeyId = findTargetKeyId(await readState());
          return targetKeyId !== null && targetKeyId !== firstKeyId;
        }, 'the engine to rotate the key on its schedule');

        const afterRotation = await readState();
        const rotatedKeyId = findTargetKeyId(afterRotation) as string;
        expect(rotatedKeyId).not.toBe(firstKeyId);
        expect(afterRotation.keys.find((key) => key.id === firstKeyId)?.deletedAt).not.toBeNull();
        expect(afterRotation.rotation.interval).toBe('48h');
        expect(Date.parse(afterRotation.rotation.nextRotationAt as string)).toBeGreaterThan(
          Date.now(),
        );

        // 4. It rotates once, not once per check: the fresh key is not due, so later checks pass.
        await new Promise<void>((resolve) => setTimeout(resolve, ROTATION_CHECKS_WINDOW_MS));
        expect(findTargetKeyId(await readState())).toBe(rotatedKeyId);

        // 5. The trail records it as the engine's own work, and the operator's schedule change as
        //    theirs — both against the key each concerns.
        const auditRows = await dataSource().query<
          Array<{ action: string; actor_type: string; resource_id: string }>
        >(
          `SELECT action, actor_type, resource_id FROM audit_log
            WHERE resource_type = 'encryption_key' AND resource_id = ANY($1::text[])
            ORDER BY occurred_at, id`,
          [[firstKeyId, rotatedKeyId]],
        );

        expect(auditRows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: 'encryption.rotation_schedule_changed',
              actor_type: 'operator',
              resource_id: firstKeyId,
            }),
            expect.objectContaining({
              action: 'encryption.key_added',
              actor_type: 'system',
              resource_id: rotatedKeyId,
            }),
            expect.objectContaining({
              action: 'encryption.key_superseded',
              actor_type: 'system',
              resource_id: firstKeyId,
            }),
          ]),
        );
      } finally {
        await http()
          .patch('/v1/admin/encryption/rotation')
          .send({ interval: originalInterval })
          .expect(200);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rotates the master key: a boot under ENCRYPTION_KEY_PREVIOUS re-wraps every key, the new key alone reads every row, an unrelated key fails naming the fingerprint, and rotating back restores the shipped key',
    async () => {
      const { onboardingId, email, auditId, auditMetadata } = getSeeded();
      const shipped = getShippedMasterKey();
      const shippedFingerprint = fingerprintOf(shipped);
      const secondFingerprint = fingerprintOf(SECOND_MASTER_KEY);
      expect(secondFingerprint).not.toBe(shippedFingerprint);
      expect(await readKekFingerprints()).toEqual([shippedFingerprint]);

      /** Every onboarding and a page of audit rows decrypt, and the seeded ones read back whole. */
      const expectEveryRowReadable = async (): Promise<void> => {
        const onboardings = await dataSource().getRepository(OnboardingEntity).find();
        expect(onboardings.length).toBeGreaterThan(0);
        expect(onboardings.find((row) => row.id === onboardingId)?.context).toEqual({ email });

        const audits = await dataSource().getRepository(AuditLogEntity).find({ take: 500 });
        expect(audits.length).toBeGreaterThan(0);
        const audit = await dataSource().getRepository(AuditLogEntity).findOneByOrFail({
          id: auditId,
        });
        expect(audit.metadata).toEqual(auditMetadata);
      };

      // 1. The second key as ENCRYPTION_KEY, the shipped one as ENCRYPTION_KEY_PREVIOUS: boot
      //    re-wraps every data key, retired ones included, and nothing stays under the old one.
      await closeApp();
      await openApp(AppMode.API_ONLY, {
        ENCRYPTION_KEY: SECOND_MASTER_KEY,
        ENCRYPTION_KEY_PREVIOUS: shipped,
      });
      expect(await readKekFingerprints()).toEqual([secondFingerprint]);
      await expectEveryRowReadable();

      // 2. The second key alone, as after the operator removes ENCRYPTION_KEY_PREVIOUS.
      await closeApp();
      await openApp(AppMode.API_ONLY, {
        ENCRYPTION_KEY: SECOND_MASTER_KEY,
        ENCRYPTION_KEY_PREVIOUS: undefined,
      });
      expect(await readKekFingerprints()).toEqual([secondFingerprint]);
      await expectEveryRowReadable();

      // 3. A key that matches nothing the database holds: boot fails, names the fingerprint the
      //    rows carry, and changes nothing.
      await closeApp();
      await expect(
        openApp(AppMode.API_ONLY, {
          ENCRYPTION_KEY: UNRELATED_MASTER_KEY,
          ENCRYPTION_KEY_PREVIOUS: undefined,
        }),
      ).rejects.toThrow(new RegExp(`fingerprint "${secondFingerprint}"`));
      expect(app).toBeUndefined();

      // 4. Back to the shipped key, so every suite that runs after this one boots: the second key
      //    is now the one being rotated away from.
      await openApp(AppMode.ALL, { ENCRYPTION_KEY_PREVIOUS: SECOND_MASTER_KEY });
      expect(await readKekFingerprints()).toEqual([shippedFingerprint]);
      await expectEveryRowReadable();
    },
    TEST_TIMEOUT_MS,
  );
});
