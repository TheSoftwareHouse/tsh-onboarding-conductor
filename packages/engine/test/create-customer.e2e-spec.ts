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

const APPROVING_WORKFLOW_ID = 'create-customer-e2e';
const REJECTING_WORKFLOW_ID = 'create-customer-rejected-e2e';
const INVALIDATING_WORKFLOW_ID = 'create-customer-invalid-e2e';
const PLAIN_WORKFLOW_ID = 'create-customer-absent-e2e';
const WORKFLOW_IDS = [
  APPROVING_WORKFLOW_ID,
  REJECTING_WORKFLOW_ID,
  INVALIDATING_WORKFLOW_ID,
  PLAIN_WORKFLOW_ID,
];

type CustomerRow = { id: string; organization_id: string; external_id: string | null };
type OnboardingRow = {
  organization_id: string;
  customer_id: string | null;
  status: string;
  current_step: string | null;
};

describe('create-customer step (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;

  const createdOnboardingIds = new Set<string>();
  // Customers outlive a rolled-back start only by accident; the volume is shared, so each run
  // tags its external ids and removes exactly what it made.
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];

  const newExternalId = (label: string): string => {
    const externalId = `e2e-${runTag}-${label}`;

    externalIds.push(externalId);

    return externalId;
  };

  const customerWorkflow = (id: string, outcome: 'approved' | 'rejected' | 'invalid') => ({
    id,
    version: 1,
    initial: 'collect_name',
    steps: [
      {
        name: 'collect_name',
        type: 'form',
        config: { fields: { fullName: { type: 'text', required: true } } },
        edges: { success: 'register' },
      },
      { name: 'register', type: 'create-customer', edges: { success: 'finish' } },
      { name: 'finish', type: 'terminal', config: { outcome } },
    ],
  });

  const writeWorkflows = (directory: string) => {
    const documents = [
      customerWorkflow(APPROVING_WORKFLOW_ID, 'approved'),
      customerWorkflow(REJECTING_WORKFLOW_ID, 'rejected'),
      customerWorkflow(INVALIDATING_WORKFLOW_ID, 'invalid'),
      {
        id: PLAIN_WORKFLOW_ID,
        version: 1,
        initial: 'collect_name',
        steps: [
          {
            name: 'collect_name',
            type: 'form',
            config: { fields: { fullName: { type: 'text', required: true } } },
            edges: { success: 'finish' },
          },
          { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
        ],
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

  const startOnboarding = async (workflowId: string, externalId?: string): Promise<string> => {
    const response = await start({
      workflowId,
      ...(externalId ? { customerExternalId: externalId } : {}),
    }).expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  /** Runs the form submit and the empty submit at the create-customer step. */
  const runToTheEnd = async (workflowId: string, externalId: string): Promise<string> => {
    const onboardingId = await startOnboarding(workflowId, externalId);

    const formSubmit = await submit(onboardingId, { fullName: 'Ada Lovelace' });

    expect([200, 201]).toContain(formSubmit.status);
    expect(formSubmit.body).toEqual(
      expect.objectContaining({ appliedStep: 'collect_name', currentStep: 'register' }),
    );

    const customerSubmit = await submit(onboardingId, {});

    expect([200, 201]).toContain(customerSubmit.status);
    expect(customerSubmit.body).toEqual(expect.objectContaining({ appliedStep: 'register' }));

    return onboardingId;
  };

  const readOnboarding = async (onboardingId: string): Promise<OnboardingRow> => {
    const [row] = await query<OnboardingRow>(
      'SELECT organization_id, customer_id, status, current_step FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  const readCustomersByExternalId = (externalId: string): Promise<CustomerRow[]> =>
    query<CustomerRow>(
      'SELECT id, organization_id, external_id FROM customers WHERE external_id = $1',
      [externalId],
    );

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-create-customer-workflows-'));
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

      // Onboardings go first: they hold the foreign key to the customers.
      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      // Startup published these throwaway workflows into the shared workflows table.
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [WORKFLOW_IDS]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('creates one customer in the onboarding organization on the create-customer submit (a, f)', async () => {
    const externalId = newExternalId('approved');
    const onboardingId = await runToTheEnd(APPROVING_WORKFLOW_ID, externalId);

    const onboarding = await readOnboarding(onboardingId);
    const customers = await readCustomersByExternalId(externalId);

    expect(onboarding.status).toBe('approved');
    expect(customers).toHaveLength(1);
    expect(customers[0].organization_id).toBe(onboarding.organization_id);
    expect(onboarding.customer_id).toBe(customers[0].id);

    const summary = await http().get(`/v1/onboardings/${onboardingId}`).expect(200);

    expect(summary.body.customerId).toBe(customers[0].id);
  });

  it('does not create the customer before the create-customer step is submitted', async () => {
    const externalId = newExternalId('pending');
    const onboardingId = await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    await submit(onboardingId, { fullName: 'Ada Lovelace' });

    expect((await readOnboarding(onboardingId)).customer_id).toBeNull();
    expect(await readCustomersByExternalId(externalId)).toHaveLength(0);
  });

  it.each([
    ['rejected', REJECTING_WORKFLOW_ID],
    ['invalid', INVALIDATING_WORKFLOW_ID],
  ])('keeps the customer when the onboarding ends %s (b)', async (status, workflowId) => {
    const externalId = newExternalId(status);
    const onboardingId = await runToTheEnd(workflowId, externalId);

    const onboarding = await readOnboarding(onboardingId);
    const customers = await readCustomersByExternalId(externalId);

    expect(onboarding.status).toBe(status);
    expect(customers).toHaveLength(1);
    expect(onboarding.customer_id).toBe(customers[0].id);
  });

  it('reads the customer onboardings and their outcome through the customerId filter', async () => {
    const externalId = newExternalId('listed');
    const onboardingId = await runToTheEnd(REJECTING_WORKFLOW_ID, externalId);
    const [customer] = await readCustomersByExternalId(externalId);

    const response = await http()
      .get('/v1/onboardings')
      .query({ customerId: customer.id })
      .expect(200);

    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0]).toMatchObject({
      onboardingId,
      status: 'rejected',
      customerId: customer.id,
    });
  });

  it('returns no onboarding for a customerId no onboarding is linked to', async () => {
    const response = await http()
      .get('/v1/onboardings')
      .query({ customerId: randomUUID() })
      .expect(200);

    expect(response.body.items).toEqual([]);
  });

  it('lets exactly one of two concurrent starts with the same customerExternalId through', async () => {
    const customerExternalId = newExternalId('concurrent');

    const responses = await Promise.all([
      start({ workflowId: APPROVING_WORKFLOW_ID, customerExternalId }),
      start({ workflowId: APPROVING_WORKFLOW_ID, customerExternalId }),
    ]);

    for (const response of responses) {
      if (response.status === 201) {
        createdOnboardingIds.add(response.body.onboardingId as string);
      }
    }

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe(
      'CUSTOMER_EXTERNAL_ID_TAKEN',
    );
  });

  it('refuses a start that names a customerId (c)', async () => {
    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      customerId: randomUUID(),
    }).expect(400);

    expect(response.body.code).toBe('CUSTOMER_ID_NOT_ACCEPTED');
  });

  it('refuses a customerExternalId on a workflow without the create-customer step (d)', async () => {
    const response = await start({
      workflowId: PLAIN_WORKFLOW_ID,
      customerExternalId: newExternalId('plain'),
    }).expect(400);

    expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED');
  });

  it('answers 409 to a second start with a customerExternalId already taken (e)', async () => {
    const externalId = newExternalId('taken');

    await runToTheEnd(APPROVING_WORKFLOW_ID, externalId);

    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      customerExternalId: externalId,
    }).expect(409);

    expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_TAKEN');
    expect(await readCustomersByExternalId(externalId)).toHaveLength(1);
  });

  it('answers 409 at the create-customer step when the external id was taken after the start, and creates nothing', async () => {
    const externalId = newExternalId('raced');
    const onboardingId = await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    await submit(onboardingId, { fullName: 'Ada Lovelace' }).expect((response) => {
      expect([200, 201]).toContain(response.status);
    });

    const { organization_id: organizationId } = await readOnboarding(onboardingId);

    // A customer made elsewhere claims the id after the start check has passed.
    await query('INSERT INTO customers (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      randomUUID(),
      organizationId,
      externalId,
    ]);

    const response = await submit(onboardingId, {});

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_TAKEN');

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.current_step).toBe('register');
    expect(onboarding.customer_id).toBeNull();
    expect(await readCustomersByExternalId(externalId)).toHaveLength(1);
  });

  it('answers 409 to a second start with a customerExternalId an unfinished onboarding already holds', async () => {
    const externalId = newExternalId('in-flight');

    await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      customerExternalId: externalId,
    }).expect(409);

    expect(response.body.code).toBe('CUSTOMER_EXTERNAL_ID_TAKEN');
  });
});
