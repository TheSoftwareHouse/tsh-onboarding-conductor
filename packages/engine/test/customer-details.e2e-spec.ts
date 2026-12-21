import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { CustomerEntity } from '../src/customers/entity/customer.entity';
import { OnboardingEntity } from '../src/onboardings/entity/onboarding.entity';
import {
  createOperator,
  deleteOperators,
  getDefaultOrganizationId,
  type Operator,
} from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createDefaultOrganizationApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';

const ORIGINAL_KEY_RING_REFRESH_INTERVAL_MS = process.env.ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS;
process.env.ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS = '1000';

const ENVELOPE_MARKER = '__tsh_enc';
const WAIT_TIMEOUT_MS = 30000;
const WAIT_POLL_INTERVAL_MS = 250;
const TEST_TIMEOUT_MS = 120000;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const CREATES_WORKFLOW_ID = 'customer-details-creates-e2e';
const REQUIRES_WORKFLOW_ID = 'customer-details-requires-e2e';
const WORKFLOW_IDS = [CREATES_WORKFLOW_ID, REQUIRES_WORKFLOW_ID];

const COLLECTED_NAME = 'Ada Lovelace';
const UNDECLARED_VALUE = 'undeclared-secret-value';

type CustomerRow = { id: string; organization_id: string };
type OnboardingRow = { status: string };
type AuditRow = { actor_id: string; resource_type: string; metadata: Record<string, unknown> };

describe('admin customer details (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let admin: Operator;
  let manager: Operator;

  const createdOnboardingIds = new Set<string>();
  const createdCustomerIds = new Set<string>();
  const createdAgreementIds = new Set<string>();
  // The volume is shared, so each run tags what it creates and removes exactly that.
  const runTag = randomUUID().slice(0, 8);
  const foreignOrganizationId = `e2e-org-${runTag}`;

  const externalId = (label: string): string => `e2e-${runTag}-${label}`;

  const formStep = (next: string) => ({
    name: 'collect_name',
    type: 'form',
    config: { fields: { fullName: { type: 'text', required: true } } },
    edges: { success: next },
  });

  const terminalStep = { name: 'finish', type: 'terminal', config: { outcome: 'approved' } };

  const writeWorkflows = (directory: string) => {
    const documents = [
      {
        id: CREATES_WORKFLOW_ID,
        version: 1,
        initial: 'collect_name',
        steps: [
          formStep('register'),
          { name: 'register', type: 'create-customer', edges: { success: 'finish' } },
          terminalStep,
        ],
      },
      {
        id: REQUIRES_WORKFLOW_ID,
        version: 1,
        initial: 'collect_name',
        customer: { mode: 'requires-existing' },
        steps: [formStep('finish'), terminalStep],
      },
    ];

    for (const document of documents) {
      writeFileSync(path.join(directory, `${document.id}.workflow.json`), JSON.stringify(document));
    }
  };

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  let consumerKey: ConsumerApiKey;

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const asAdmin = (url: string, operator: Operator = admin) =>
    http().get(url).set('Cookie', operator.cookie);

  const startOnboarding = async (body: Record<string, unknown>): Promise<string> => {
    const response = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send(body)
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  const readStatus = async (onboardingId: string): Promise<string> => {
    const [row] = await query<OnboardingRow>('SELECT status FROM onboardings WHERE id = $1', [
      onboardingId,
    ]);

    return row.status;
  };

  /** A `creates` workflow run to its end: a finished onboarding, and the customer it made. */
  const createCustomer = async (
    value: string,
  ): Promise<{ customer: CustomerRow; onboardingId: string }> => {
    const onboardingId = await startOnboarding({
      workflowId: CREATES_WORKFLOW_ID,
      customerExternalId: value,
    });

    await submit(onboardingId, { fullName: COLLECTED_NAME });
    await submit(onboardingId, {});

    const [customer] = await query<CustomerRow>(
      'SELECT id, organization_id FROM customers WHERE external_id = $1',
      [value],
    );

    expect(customer).toBeDefined();
    createdCustomerIds.add(customer.id);

    return { customer, onboardingId };
  };

  const seedForeignCustomer = async (): Promise<string> => {
    const id = randomUUID();

    await query(
      `INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())
       ON CONFLICT ("id") DO NOTHING`,
      [foreignOrganizationId, `E2E ${runTag}`, foreignOrganizationId],
    );
    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      id,
      foreignOrganizationId,
      externalId('foreign'),
    ]);
    createdCustomerIds.add(id);

    return id;
  };

  /** Links an agreement version to an onboarding through SQL; the engine's accept flow is not under test. */
  const seedAgreementLink = async (
    organizationId: string,
    onboardingId: string,
    versions: { version: number; status: 'pending' | 'accepted'; acceptedAt: string | null }[],
  ): Promise<string> => {
    const agreementId = randomUUID();
    const key = `e2e-${runTag}-terms`;

    await query('INSERT INTO agreements (id, key, type, organization_id) VALUES ($1, $2, $3, $4)', [
      agreementId,
      key,
      'terms_and_conditions',
      organizationId,
    ]);
    createdAgreementIds.add(agreementId);

    for (const { version, status, acceptedAt } of versions) {
      const versionId = randomUUID();

      await query(
        'INSERT INTO agreement_versions (agreement_version_id, agreement_id, version) VALUES ($1, $2, $3)',
        [versionId, agreementId, version],
      );
      await query(
        `INSERT INTO onboarding_agreements (onboarding_id, agreement_version_id, status, accepted_at)
         VALUES ($1, $2, $3, $4)`,
        [onboardingId, versionId, status, acceptedAt],
      );
    }

    return key;
  };

  const waitUntil = async (condition: () => Promise<boolean>, what: string): Promise<void> => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;

    while (Date.now() < deadline) {
      if (await condition()) {
        return;
      }

      await sleep(WAIT_POLL_INTERVAL_MS);
    }

    throw new Error(`Timed out after ${WAIT_TIMEOUT_MS}ms waiting for ${what}`);
  };

  const dataReadRows = async (customerId: string): Promise<AuditRow[]> => {
    const rows = await getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({
        where: { action: 'customer.data_read', resourceId: customerId },
        order: { occurredAt: 'ASC' },
      });

    return rows.map((row) => ({
      actor_id: row.actorId,
      resource_type: row.resourceType,
      metadata: row.metadata,
    }));
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-customer-details-workflows-'));
    writeWorkflows(workflowsDir);

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    // Sibling suites in this process point this at a live server of their own, so it is reset
    // rather than inherited; everything else comes from .env.
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;

    const { AppModule } = await import('../src/app.module');

    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);

    const activeOrganizationId = await getDefaultOrganizationId(app);

    admin = await createOperator(app, {
      organizationRole: 'admin',
      twoFactor: true,
      activeOrganizationId,
    });
    manager = await createOperator(app, {
      organizationRole: 'manager',
      twoFactor: true,
      activeOrganizationId,
    });
    consumerKey = await createDefaultOrganizationApiKey(app);
  });

  afterAll(async () => {
    let cleanupFailure: unknown;

    if (app) {
      try {
        const dataSource = app.get(DataSource);
        const customerIds = Array.from(createdCustomerIds);

        // Onboardings go first: they hold the links to the agreement versions and the key to the
        // customers; the customers hold a RESTRICT key to the organization, which goes last.
        if (createdOnboardingIds.size > 0) {
          const ids = Array.from(createdOnboardingIds);

          await dataSource.query(
            'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
            [ids],
          );
          await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
        }

        await dataSource.query('DELETE FROM agreements WHERE id = ANY($1::uuid[])', [
          Array.from(createdAgreementIds),
        ]);
        await dataSource.query(
          `DELETE FROM audit_log WHERE resource_type = 'customer' AND resource_id = ANY($1::text[])`,
          [customerIds],
        );
        await dataSource.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds]);
        await dataSource.query('DELETE FROM customers WHERE organization_id = $1', [
          foreignOrganizationId,
        ]);
        await dataSource.query('DELETE FROM auth."organization" WHERE id = $1', [
          foreignOrganizationId,
        ]);

        await deleteConsumerApiKeys(app);
        await deleteOperators(app);

        // Startup published these throwaway workflows into the shared workflows table.
        await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [WORKFLOW_IDS]);
      } catch (error) {
        cleanupFailure = error;
      } finally {
        await app.close();
        app = undefined;
      }
    }

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }

    for (const [name, original] of [
      ['ENCRYPTION_KEY_RING_REFRESH_INTERVAL_MS', ORIGINAL_KEY_RING_REFRESH_INTERVAL_MS],
    ] as const) {
      if (original === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = original;
      }
    }

    if (cleanupFailure) {
      throw cleanupFailure;
    }
  });

  it('lists every onboarding of the customer with key, version and status (AC1)', async () => {
    const { customer, onboardingId: finishedId } = await createCustomer(externalId('onboardings'));
    const openId = await startOnboarding({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: customer.id,
    });

    const response = await asAdmin(`/v1/admin/customers/${customer.id}/onboardings`).expect(200);
    const items = response.body.items as { id: string; status: string }[];

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.id).sort()).toEqual([finishedId, openId].sort());
    expect(items.find((item) => item.id === openId)).toEqual({
      id: openId,
      workflowKey: REQUIRES_WORKFLOW_ID,
      workflowVersion: 1,
      status: 'awaiting_user',
      createdAt: expect.any(String),
      completedAt: null,
    });

    const finished = items.find((item) => item.id === finishedId);

    expect(finished).toEqual({
      id: finishedId,
      workflowKey: CREATES_WORKFLOW_ID,
      workflowVersion: 1,
      status: await readStatus(finishedId),
      createdAt: expect.any(String),
      completedAt: expect.any(String),
    });
    expect(finished?.status).not.toBe('awaiting_user');
  });

  it('returns one row per accepted agreement version with its own date, no pending link (AC2)', async () => {
    const { customer, onboardingId } = await createCustomer(externalId('agreements'));
    const key = await seedAgreementLink(customer.organization_id, onboardingId, [
      { version: 1, status: 'accepted', acceptedAt: '2026-01-10T10:00:00.000Z' },
      { version: 2, status: 'accepted', acceptedAt: '2026-03-20T12:30:00.000Z' },
      { version: 3, status: 'pending', acceptedAt: null },
    ]);

    const response = await asAdmin(`/v1/admin/customers/${customer.id}/agreements`).expect(200);

    expect(response.body.items).toEqual([
      {
        key,
        type: 'terms_and_conditions',
        version: 2,
        acceptedAt: '2026-03-20T12:30:00.000Z',
        onboardingId,
      },
      {
        key,
        type: 'terms_and_conditions',
        version: 1,
        acceptedAt: '2026-01-10T10:00:00.000Z',
        onboardingId,
      },
    ]);
  });

  it('returns declared fields and undeclared keys, and audits the read once without values (AC3)', async () => {
    const { customer, onboardingId } = await createCustomer(externalId('data'));
    const openId = await startOnboarding({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: customer.id,
    });

    // Nothing the form step collects is undeclared, so the key is written the way the engine
    // does, through the entity (which encrypts the context when encryption is on).
    const repository = getApp().get(DataSource).getRepository(OnboardingEntity);
    const onboarding = await repository.findOneByOrFail({ id: onboardingId });

    onboarding.context = { ...onboarding.context, undeclaredNote: UNDECLARED_VALUE };
    await repository.save(onboarding);

    const response = await asAdmin(`/v1/admin/customers/${customer.id}/data`).expect(200);

    expect(response.body.customerId).toBe(customer.id);
    expect(response.body.keptData).toBeNull();

    const entries = response.body.onboardings as {
      onboardingId: string;
      workflowKey: string;
      workflowVersion: number;
      fields: { key: string; label: string; value: unknown }[];
      otherData: Record<string, unknown> | null;
    }[];

    expect(entries.map((entry) => entry.onboardingId).sort()).toEqual(
      [onboardingId, openId].sort(),
    );

    const finished = entries.find((entry) => entry.onboardingId === onboardingId);

    expect(finished).toMatchObject({
      workflowKey: CREATES_WORKFLOW_ID,
      workflowVersion: 1,
      fields: [{ key: 'fullName', label: 'Full name', value: COLLECTED_NAME }],
      otherData: { undeclaredNote: UNDECLARED_VALUE },
    });

    const rows = await dataReadRows(customer.id);

    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(admin.userId);
    expect(rows[0].resource_type).toBe('customer');
    expect(rows[0].metadata).toEqual({ onboardingIds: expect.any(Array) });
    expect((rows[0].metadata.onboardingIds as string[]).slice().sort()).toEqual(
      [onboardingId, openId].sort(),
    );
    expect(JSON.stringify(rows[0])).not.toContain(COLLECTED_NAME);
    expect(JSON.stringify(rows[0])).not.toContain(UNDECLARED_VALUE);

    // A second open is a second read.
    await asAdmin(`/v1/admin/customers/${customer.id}/data`).expect(200);

    expect(await dataReadRows(customer.id)).toHaveLength(2);
  });

  it('returns the data kept on the customer, stored encrypted, with labels and update time (AC3)', async () => {
    const { customer } = await createCustomer(externalId('kept-data'));
    const repository = getApp().get(DataSource).getRepository(CustomerEntity);
    const entity = await repository.findOneByOrFail({ id: customer.id });

    entity.keptData = { documentExpiry: '2030-01-01', fullName: COLLECTED_NAME };
    entity.keptDataUpdatedAt = new Date('2026-12-03T10:00:00.000Z');
    await repository.save(entity);

    const response = await asAdmin(`/v1/admin/customers/${customer.id}/data`).expect(200);

    expect(response.body.keptData).toEqual({
      fields: [
        { key: 'documentExpiry', label: 'Document expiry', value: '2030-01-01' },
        { key: 'fullName', label: 'Full name', value: COLLECTED_NAME },
      ],
      updatedAt: '2026-12-03T10:00:00.000Z',
    });

    const rows = await dataReadRows(customer.id);

    expect(JSON.stringify(rows)).not.toContain(COLLECTED_NAME);
  });

  it('audits a read of a customer without onboardings (AC3)', async () => {
    const { customer } = await createCustomer(externalId('empty-data'));
    const emptyId = randomUUID();

    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      emptyId,
      customer.organization_id,
      externalId('no-onboardings'),
    ]);
    createdCustomerIds.add(emptyId);

    const response = await asAdmin(`/v1/admin/customers/${emptyId}/data`).expect(200);

    expect(response.body).toEqual({ customerId: emptyId, keptData: null, onboardings: [] });

    const rows = await dataReadRows(emptyId);

    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toEqual({ onboardingIds: [] });
  });

  it('writes no data-read row for the other reads (AC3)', async () => {
    const { customer } = await createCustomer(externalId('no-audit'));

    await asAdmin(`/v1/admin/customers/${customer.id}`).expect(200);
    await asAdmin(`/v1/admin/customers?search=${encodeURIComponent(runTag)}`).expect(200);
    await asAdmin(`/v1/admin/customers/${customer.id}/onboardings`).expect(200);
    await asAdmin(`/v1/admin/customers/${customer.id}/agreements`).expect(200);

    expect(await dataReadRows(customer.id)).toEqual([]);
  });

  it("answers 404 on all three routes for another organization's customer, and writes no audit row", async () => {
    const foreignId = await seedForeignCustomer();

    for (const suffix of ['onboardings', 'agreements', 'data']) {
      const response = await asAdmin(`/v1/admin/customers/${foreignId}/${suffix}`).expect(404);

      expect(response.body.code).toBe('CUSTOMER_NOT_FOUND');
    }

    const unknown = await asAdmin(`/v1/admin/customers/${randomUUID()}/data`).expect(404);

    expect(unknown.body.code).toBe('CUSTOMER_NOT_FOUND');
    expect(await dataReadRows(foreignId)).toEqual([]);
  });

  it('answers 401 without a session and 200 to a manager', async () => {
    const { customer } = await createCustomer(externalId('roles'));

    for (const suffix of ['onboardings', 'agreements', 'data']) {
      const url = `/v1/admin/customers/${customer.id}/${suffix}`;
      const anonymous = await http().get(url).expect(401);

      expect(anonymous.body.code).toBe('ADMIN_SESSION_REQUIRED');

      await asAdmin(url, manager).expect(200);
    }

    const rows = await dataReadRows(customer.id);

    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(manager.userId);
  });

  it(
    'returns the plaintext value while encryption is on, with the stored context encrypted',
    async () => {
      await waitUntil(async () => {
        const state = (await asAdmin('/v1/admin/encryption')).body as {
          keys: Array<{ active: boolean }>;
        };

        return state.keys.some((key) => key.active);
      }, 'the encryption key to activate');

      const { customer, onboardingId } = await createCustomer(externalId('encrypted'));
      const [stored] = await query<{ context: Record<string, unknown> }>(
        'SELECT context FROM onboardings WHERE id = $1',
        [onboardingId],
      );

      expect(ENVELOPE_MARKER in stored.context).toBe(true);
      expect(JSON.stringify(stored.context)).not.toContain(COLLECTED_NAME);

      const response = await asAdmin(`/v1/admin/customers/${customer.id}/data`).expect(200);

      expect(response.body.onboardings).toEqual([
        expect.objectContaining({
          onboardingId,
          fields: [{ key: 'fullName', label: 'Full name', value: COLLECTED_NAME }],
        }),
      ]);
    },
    TEST_TIMEOUT_MS,
  );
});
