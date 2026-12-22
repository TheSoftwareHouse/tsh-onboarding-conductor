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

const CREATES_WORKFLOW_ID = 'customers-api-creates-e2e';
const REQUIRES_WORKFLOW_ID = 'customers-api-requires-e2e';
const WORKFLOW_IDS = [CREATES_WORKFLOW_ID, REQUIRES_WORKFLOW_ID];

type CustomerRow = { id: string; organization_id: string; external_id: string | null };
type OnboardingRow = { customer_external_id: string | null; status: string };
type AuditRow = { actor_id: string; resource_type: string; metadata: Record<string, unknown> };

describe('admin customer API (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let admin: Operator;
  let manager: Operator;

  const createdOnboardingIds = new Set<string>();
  const createdCustomerIds = new Set<string>();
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

  const asAdmin = (method: 'get' | 'patch', url: string, operator: Operator = admin) =>
    http()[method](url).set('Cookie', operator.cookie);

  const patch = (id: string, body: Record<string, unknown>, operator: Operator = admin) =>
    asAdmin('patch', `/v1/admin/customers/${id}`, operator).send(body);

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

  const readOnboarding = async (onboardingId: string): Promise<OnboardingRow> => {
    const [row] = await query<OnboardingRow>(
      'SELECT customer_external_id, status FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  /** Creates a customer the way an integrator can today: a `creates` workflow run to its step. */
  const createCustomer = async (
    value: string,
  ): Promise<{ customer: CustomerRow; onboardingId: string }> => {
    const onboardingId = await startOnboarding({
      workflowId: CREATES_WORKFLOW_ID,
      customerExternalId: value,
    });

    await submit(onboardingId, { fullName: 'Ada Lovelace' });
    await submit(onboardingId, {});

    const [customer] = await query<CustomerRow>(
      'SELECT id, organization_id, external_id FROM customers WHERE external_id = $1',
      [value],
    );

    expect(customer).toBeDefined();
    createdCustomerIds.add(customer.id);

    return { customer, onboardingId };
  };

  const changeAuditRows = async (customerId: string): Promise<AuditRow[]> => {
    const rows = await getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({
        where: { action: 'customer.external_id_changed', resourceId: customerId },
        order: { occurredAt: 'ASC' },
      });

    return rows.map((row) => ({
      actor_id: row.actorId,
      resource_type: row.resourceType,
      metadata: row.metadata,
    }));
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-customers-workflows-'));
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
    if (app) {
      const dataSource = app.get(DataSource);
      const customerIds = Array.from(createdCustomerIds);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      // Onboardings go first: they hold the foreign key to the customers, and the customers hold
      // a RESTRICT key to the organization, so the test-owned organization goes last.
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
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('returns a customer created with an external ID by id and by that value (a)', async () => {
    const value = externalId('read');
    const { customer, onboardingId } = await createCustomer(value);

    const byId = await asAdmin('get', `/v1/admin/customers/${customer.id}`).expect(200);

    expect(byId.body).toEqual({
      id: customer.id,
      externalId: value,
      createdAt: expect.any(String),
      documentExpiry: null,
    });

    const byValue = await asAdmin(
      'get',
      `/v1/admin/customers?externalId=${encodeURIComponent(value)}`,
    ).expect(200);

    expect(byValue.body.items).toEqual([
      { ...byId.body, latestOnboarding: expect.objectContaining({ id: onboardingId }) },
    ]);
  });

  it('changes the ID on the customer and its open onboarding, not on a finished one (b)', async () => {
    const oldValue = externalId('change-old');
    const newValue = externalId('change-new');
    const { customer, onboardingId: finishedId } = await createCustomer(oldValue);
    const openId = await startOnboarding({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: customer.id,
    });

    const response = await patch(customer.id, { externalId: newValue }).expect(200);

    expect(response.body).toEqual({
      id: customer.id,
      externalId: newValue,
      createdAt: expect.any(String),
      documentExpiry: null,
    });

    const read = await asAdmin('get', `/v1/admin/customers/${customer.id}`).expect(200);

    expect(read.body.externalId).toBe(newValue);
    expect((await readOnboarding(openId)).customer_external_id).toBe(newValue);

    const finished = await readOnboarding(finishedId);

    expect(finished.status).not.toBe('awaiting_user');
    expect(finished.customer_external_id).toBe(oldValue);
  });

  it("finds nothing for an unknown value or another organization's customer (c)", async () => {
    const empty = await asAdmin(
      'get',
      `/v1/admin/customers?externalId=${encodeURIComponent(externalId('unknown'))}`,
    ).expect(200);

    expect(empty.body.items).toEqual([]);

    const foreignCustomerId = randomUUID();
    const foreignValue = externalId('foreign');

    await query(
      'INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())',
      [foreignOrganizationId, `E2E ${runTag}`, foreignOrganizationId],
    );
    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      foreignCustomerId,
      foreignOrganizationId,
      foreignValue,
    ]);

    const byValue = await asAdmin(
      'get',
      `/v1/admin/customers?externalId=${encodeURIComponent(foreignValue)}`,
    ).expect(200);

    expect(byValue.body.items).toEqual([]);

    const byId = await asAdmin('get', `/v1/admin/customers/${foreignCustomerId}`).expect(404);

    expect(byId.body.code).toBe('CUSTOMER_NOT_FOUND');

    const patched = await patch(foreignCustomerId, { externalId: externalId('hijack') }).expect(
      404,
    );

    expect(patched.body.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('answers 404 to an unknown id and 400 to one that is not a UUID', async () => {
    const unknown = await asAdmin('get', `/v1/admin/customers/${randomUUID()}`).expect(404);

    expect(unknown.body.code).toBe('CUSTOMER_NOT_FOUND');

    await asAdmin('get', '/v1/admin/customers/not-a-uuid').expect(400);
  });

  it('refuses a value another customer or a customerless open onboarding holds (d)', async () => {
    const heldByCustomer = externalId('held-customer');
    const heldByOnboarding = externalId('held-onboarding');

    await createCustomer(heldByCustomer);

    const { customer } = await createCustomer(externalId('wants-change'));

    await startOnboarding({
      workflowId: CREATES_WORKFLOW_ID,
      customerExternalId: heldByOnboarding,
    });

    for (const value of [heldByCustomer, heldByOnboarding]) {
      const response = await patch(customer.id, { externalId: value }).expect(409);

      expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_TAKEN');
    }

    const read = await asAdmin('get', `/v1/admin/customers/${customer.id}`).expect(200);

    expect(read.body.externalId).toBe(customer.external_id);
    expect(await changeAuditRows(customer.id)).toEqual([]);
  });

  it('clears the ID with null and refuses an empty string or a missing key (e)', async () => {
    const { customer } = await createCustomer(externalId('clear'));

    await patch(customer.id, { externalId: '' }).expect(400);
    await patch(customer.id, {}).expect(400);

    const cleared = await patch(customer.id, { externalId: null }).expect(200);

    expect(cleared.body.externalId).toBeNull();

    const read = await asAdmin('get', `/v1/admin/customers/${customer.id}`).expect(200);

    expect(read.body.externalId).toBeNull();
  });

  it('answers 401 without a session and lets a manager read and write (f)', async () => {
    const { customer } = await createCustomer(externalId('roles'));

    const unauthenticatedGet = await http().get(`/v1/admin/customers/${customer.id}`).expect(401);
    const unauthenticatedPatch = await http()
      .patch(`/v1/admin/customers/${customer.id}`)
      .send({ externalId: externalId('anonymous') })
      .expect(401);

    expect(unauthenticatedGet.body.code).toBe('ADMIN_SESSION_REQUIRED');
    expect(unauthenticatedPatch.body.code).toBe('ADMIN_SESSION_REQUIRED');

    await asAdmin('get', `/v1/admin/customers/${customer.id}`, manager).expect(200);
    await asAdmin('get', '/v1/admin/customers', manager).expect(200);

    const updated = await patch(customer.id, { externalId: externalId('by-manager') }, manager);

    expect(updated.status).toBe(200);
    expect(updated.body.externalId).toBe(externalId('by-manager'));
  });

  it('audits a change once and an unchanged value not at all (g)', async () => {
    const oldValue = externalId('audit-old');
    const newValue = externalId('audit-new');
    const { customer } = await createCustomer(oldValue);

    await patch(customer.id, { externalId: newValue }).expect(200);

    const rows = await changeAuditRows(customer.id);

    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(admin.userId);
    expect(rows[0].resource_type).toBe('customer');
    expect(rows[0].metadata).toMatchObject({
      previousExternalId: oldValue,
      externalId: newValue,
      onboardingsUpdated: 0,
    });

    await patch(customer.id, { externalId: newValue }).expect(200);

    expect(await changeAuditRows(customer.id)).toHaveLength(1);
  });

  const list = (search: string, operator: Operator = admin) =>
    asAdmin('get', `/v1/admin/customers?search=${encodeURIComponent(search)}`, operator);

  const seedCustomer = async (organizationId: string, value: string | null): Promise<string> => {
    const id = randomUUID();

    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      id,
      organizationId,
      value,
    ]);
    createdCustomerIds.add(id);

    return id;
  };

  it('reports the newest onboarding of each customer, or null without one (h)', async () => {
    const { customer, onboardingId: firstId } = await createCustomer(externalId('latest'));
    const newerId = await startOnboarding({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: customer.id,
    });
    const withoutOnboardingId = await seedCustomer(
      customer.organization_id,
      externalId('latest-none'),
    );

    const response = await list(externalId('latest')).expect(200);
    const items = response.body.items as { id: string; latestOnboarding: unknown }[];

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.id).sort()).toEqual([customer.id, withoutOnboardingId].sort());
    expect(items.find((item) => item.id === customer.id)?.latestOnboarding).toEqual({
      id: newerId,
      status: (await readOnboarding(newerId)).status,
      createdAt: expect.any(String),
    });
    expect((await readOnboarding(newerId)).status).toBe('awaiting_user');
    expect((await readOnboarding(firstId)).status).not.toBe('awaiting_user');
    expect(items.find((item) => item.id === withoutOnboardingId)?.latestOnboarding).toBeNull();
  });

  it('searches the external ID by fragment, the id, and treats % literally (i)', async () => {
    const value = externalId('Search-Middle-Fragment');
    const { customer } = await createCustomer(value);
    const percentId = await seedCustomer(customer.organization_id, externalId('100%-literal'));
    // Would match `<runTag>-100%` if the `%` were read as a wildcard.
    const noPercentId = await seedCustomer(customer.organization_id, externalId('100-no-percent'));

    // Every search carries this run's tag, so rows a crashed run left on the shared volume never match.
    const byFragment = await list(`${runTag}-search-middle-FRAGMENT`).expect(200);

    expect(byFragment.body.items.map((item: { id: string }) => item.id)).toEqual([customer.id]);

    const byId = await list(customer.id).expect(200);

    expect(byId.body.items.map((item: { id: string }) => item.id)).toEqual([customer.id]);

    const byPercent = await list(`${runTag}-100%`).expect(200);

    expect(byPercent.body.items.map((item: { id: string }) => item.id)).toEqual([percentId]);
    expect(byPercent.body.items.map((item: { id: string }) => item.id)).not.toContain(noPercentId);

    const nonUuid = await list('not-a-uuid-at-all').expect(200);

    expect(nonUuid.body.items).toEqual([]);
  });

  it("keeps another organization's customer out of search and lets a manager read (j)", async () => {
    const foreignValue = externalId('foreign-search');

    await query(
      `INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())
       ON CONFLICT ("id") DO NOTHING`,
      [foreignOrganizationId, `E2E ${runTag}`, foreignOrganizationId],
    );

    const foreignId = await seedCustomer(foreignOrganizationId, foreignValue);

    const byFragment = await list('foreign-search').expect(200);

    expect(byFragment.body.items).toEqual([]);

    const byId = await list(foreignId).expect(200);

    expect(byId.body.items).toEqual([]);

    await list('foreign-search', manager).expect(200);
    await http().get('/v1/admin/customers?search=foreign-search').expect(401);
  });
});
