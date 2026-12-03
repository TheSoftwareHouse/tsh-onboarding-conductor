import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { startE2eServer } from './e2e-server';

const CREATES_WORKFLOW_ID = 'existing-customer-creates-e2e';
const EITHER_WORKFLOW_ID = 'existing-customer-either-e2e';
const REQUIRES_WORKFLOW_ID = 'existing-customer-requires-e2e';
const WORKFLOW_IDS = [CREATES_WORKFLOW_ID, EITHER_WORKFLOW_ID, REQUIRES_WORKFLOW_ID];

type CustomerRow = { id: string; organization_id: string; external_id: string | null };
type OnboardingRow = {
  organization_id: string;
  customer_id: string | null;
  customer_external_id: string | null;
  current_step: string | null;
};

describe('starting an onboarding for an existing customer (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;

  const createdOnboardingIds = new Set<string>();
  // The volume is shared, so each run tags what it creates and removes exactly that.
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];
  const foreignOrganizationId = `e2e-org-${runTag}`;

  const newExternalId = (label: string): string => {
    const externalId = `e2e-${runTag}-${label}`;

    externalIds.push(externalId);

    return externalId;
  };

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
        id: EITHER_WORKFLOW_ID,
        version: 1,
        initial: 'collect_name',
        steps: [
          formStep('register'),
          {
            name: 'register',
            type: 'create-customer',
            config: { acceptExisting: true },
            edges: { success: 'finish' },
          },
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

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const start = (body: Record<string, unknown>) => http().post('/v1/onboardings').send(body);

  const startOnboarding = async (body: Record<string, unknown>): Promise<string> => {
    const response = await start(body).expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  const readOnboarding = async (onboardingId: string): Promise<OnboardingRow> => {
    const [row] = await query<OnboardingRow>(
      'SELECT organization_id, customer_id, customer_external_id, current_step FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  const readCustomersByExternalId = (externalId: string): Promise<CustomerRow[]> =>
    query<CustomerRow>(
      'SELECT id, organization_id, external_id FROM customers WHERE external_id = $1',
      [externalId],
    );

  const countCustomersOf = async (organizationId: string): Promise<number> => {
    const [row] = await query<{ count: number }>(
      'SELECT count(*)::int AS count FROM customers WHERE organization_id = $1',
      [organizationId],
    );

    return row.count;
  };

  /** Creates a customer the way an integrator can today: a `creates` workflow run to its step. */
  const createCustomer = async (label: string): Promise<CustomerRow> => {
    const externalId = newExternalId(label);
    const onboardingId = await startOnboarding({
      workflowId: CREATES_WORKFLOW_ID,
      customerExternalId: externalId,
    });

    await submit(onboardingId, { fullName: 'Ada Lovelace' });
    await submit(onboardingId, {});

    const [customer] = await readCustomersByExternalId(externalId);

    expect(customer).toBeDefined();

    return customer;
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-existing-customer-workflows-'));
    writeWorkflows(workflowsDir);

    // This suite sends no admin session; admin auth has its own e2e spec.
    process.env.ADMIN_AUTH_ENABLED = 'false';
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
  });

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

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
      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await dataSource.query('DELETE FROM customers WHERE organization_id = $1', [
        foreignOrganizationId,
      ]);
      await dataSource.query('DELETE FROM auth."organization" WHERE id = $1', [
        foreignOrganizationId,
      ]);

      // Startup published these throwaway workflows into the shared workflows table.
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [WORKFLOW_IDS]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('links a requires-existing start to the customer at once and shows it in the summary (a)', async () => {
    const customer = await createCustomer('linked');
    const onboardingId = await startOnboarding({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: customer.id,
    });

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.customer_id).toBe(customer.id);
    expect(onboarding.organization_id).toBe(customer.organization_id);
    expect(onboarding.customer_external_id).toBe(customer.external_id);
    expect(onboarding.current_step).toBe('collect_name');

    const summary = await http().get(`/v1/onboardings/${onboardingId}`).expect(200);

    expect(summary.body.customerId).toBe(customer.id);
  });

  it('refuses a requires-existing start without a customerId (b)', async () => {
    const response = await start({ workflowId: REQUIRES_WORKFLOW_ID }).expect(400);

    expect(response.body.code).toBe('CUSTOMER_ID_REQUIRED');
  });

  it('answers 404 to an unknown customerId (c)', async () => {
    const response = await start({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: randomUUID(),
    }).expect(404);

    expect(response.body.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it("answers 404 to a customerId of another organization's customer (c)", async () => {
    const foreignCustomerId = randomUUID();

    await query(
      'INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())',
      [foreignOrganizationId, `E2E ${runTag}`, foreignOrganizationId],
    );
    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      foreignCustomerId,
      foreignOrganizationId,
      newExternalId('foreign'),
    ]);

    const response = await start({
      workflowId: REQUIRES_WORKFLOW_ID,
      customerId: foreignCustomerId,
    }).expect(404);

    expect(response.body.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('creates the customer at the step of an either workflow started without a customerId (d)', async () => {
    const externalId = newExternalId('either-new');
    const onboardingId = await startOnboarding({
      workflowId: EITHER_WORKFLOW_ID,
      customerExternalId: externalId,
    });

    await submit(onboardingId, { fullName: 'Ada Lovelace' });

    expect((await readOnboarding(onboardingId)).customer_id).toBeNull();
    expect(await readCustomersByExternalId(externalId)).toHaveLength(0);

    await submit(onboardingId, {});

    const customers = await readCustomersByExternalId(externalId);

    expect(customers).toHaveLength(1);
    expect((await readOnboarding(onboardingId)).customer_id).toBe(customers[0].id);
  });

  it('links an either workflow started with a customerId and creates no customer at the step (d)', async () => {
    const customer = await createCustomer('either-existing');
    const onboardingId = await startOnboarding({
      workflowId: EITHER_WORKFLOW_ID,
      customerId: customer.id,
    });

    expect((await readOnboarding(onboardingId)).customer_id).toBe(customer.id);

    const customersBefore = await countCustomersOf(customer.organization_id);

    await submit(onboardingId, { fullName: 'Ada Lovelace' });

    const stepSubmit = await submit(onboardingId, {});

    expect([200, 201]).toContain(stepSubmit.status);
    expect(stepSubmit.body).toEqual(expect.objectContaining({ appliedStep: 'register' }));
    expect(await countCustomersOf(customer.organization_id)).toBe(customersBefore);
    expect((await readOnboarding(onboardingId)).customer_id).toBe(customer.id);
  });

  it('refuses a customerId on a creates workflow (e)', async () => {
    const response = await start({
      workflowId: CREATES_WORKFLOW_ID,
      customerId: randomUUID(),
    }).expect(400);

    expect(response.body.code).toBe('CUSTOMER_ID_NOT_ACCEPTED');
  });

  it('refuses a customerExternalId beside a customerId (f)', async () => {
    const customer = await createCustomer('beside');
    const response = await start({
      workflowId: EITHER_WORKFLOW_ID,
      customerId: customer.id,
      customerExternalId: newExternalId('stray'),
    }).expect(400);

    expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED');
  });
});
