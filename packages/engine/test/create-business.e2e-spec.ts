import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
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

const APPROVING_WORKFLOW_ID = 'create-business-e2e';
const REJECTING_WORKFLOW_ID = 'create-business-rejected-e2e';
const INVALIDATING_WORKFLOW_ID = 'create-business-invalid-e2e';
const PLAIN_WORKFLOW_ID = 'create-business-absent-e2e';
const REVIEWED_WORKFLOW_ID = 'create-business-reviewed-e2e';
const WORKFLOW_IDS = [
  APPROVING_WORKFLOW_ID,
  REJECTING_WORKFLOW_ID,
  INVALIDATING_WORKFLOW_ID,
  PLAIN_WORKFLOW_ID,
  REVIEWED_WORKFLOW_ID,
];

type BusinessRow = { id: string; organization_id: string; external_id: string | null };
type OnboardingRow = {
  organization_id: string;
  business_id: string | null;
  status: string;
  current_step: string | null;
};

describe('create-business step (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let admin: Operator;

  const createdOnboardingIds = new Set<string>();
  // Businesss outlive a rolled-back start only by accident; the volume is shared, so each run
  // tags its external ids and removes exactly what it made.
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];

  const newExternalId = (label: string): string => {
    const externalId = `e2e-${runTag}-${label}`;

    externalIds.push(externalId);

    return externalId;
  };

  const businessWorkflow = (id: string, outcome: 'approved' | 'rejected' | 'invalid') => ({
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
      { name: 'register', type: 'create-business', edges: { success: 'finish' } },
      { name: 'finish', type: 'terminal', config: { outcome } },
    ],
  });

  const writeWorkflows = (directory: string) => {
    const documents = [
      businessWorkflow(APPROVING_WORKFLOW_ID, 'approved'),
      businessWorkflow(REJECTING_WORKFLOW_ID, 'rejected'),
      businessWorkflow(INVALIDATING_WORKFLOW_ID, 'invalid'),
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
      {
        // A review that can reject before the business exists.
        id: REVIEWED_WORKFLOW_ID,
        version: 1,
        initial: 'review',
        steps: [
          {
            name: 'review',
            type: 'manual-review',
            edges: { approve: 'register', reject: 'refused', invalid: 'refused' },
          },
          { name: 'register', type: 'create-business', edges: { success: 'finish' } },
          { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
          { name: 'refused', type: 'terminal', config: { outcome: 'rejected' } },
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

  let consumerKey: ConsumerApiKey;

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const asAdmin = (url: string) => http().get(url).set('Cookie', admin.cookie);

  const start = (body: Record<string, unknown>) =>
    http().post('/v1/onboardings').set(CONSUMER_API_KEY_HEADER, consumerKey.key).send(body);

  const startOnboarding = async (workflowId: string, externalId?: string): Promise<string> => {
    const response = await start({
      workflowId,
      ...(externalId ? { businessExternalId: externalId } : {}),
    }).expect(201);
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

  /** Runs the form submit and the empty submit at the create-business step. */
  const runToTheEnd = async (workflowId: string, externalId: string): Promise<string> => {
    const onboardingId = await startOnboarding(workflowId, externalId);

    const formSubmit = await submit(onboardingId, { fullName: 'Ada Lovelace' });

    expect([200, 201]).toContain(formSubmit.status);
    expect(formSubmit.body).toEqual(
      expect.objectContaining({ appliedStep: 'collect_name', currentStep: 'register' }),
    );

    const businessSubmit = await submit(onboardingId, {});

    expect([200, 201]).toContain(businessSubmit.status);
    expect(businessSubmit.body).toEqual(expect.objectContaining({ appliedStep: 'register' }));

    return onboardingId;
  };

  const readOnboarding = async (onboardingId: string): Promise<OnboardingRow> => {
    const [row] = await query<OnboardingRow>(
      'SELECT organization_id, business_id, status, current_step FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  const readBusinessesByExternalId = (externalId: string): Promise<BusinessRow[]> =>
    query<BusinessRow>(
      'SELECT id, organization_id, external_id FROM businesses WHERE external_id = $1',
      [externalId],
    );

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-create-business-workflows-'));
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

    admin = await createOperator(app, {
      organizationRole: 'admin',
      twoFactor: true,
      activeOrganizationId: await getDefaultOrganizationId(app),
    });
    consumerKey = await createDefaultOrganizationApiKey(app);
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

      // Onboardings go first: they hold the foreign key to the businesses.
      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM businesses WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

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

  it('creates one business in the onboarding organization on the create-business submit (a, f)', async () => {
    const externalId = newExternalId('approved');
    const onboardingId = await runToTheEnd(APPROVING_WORKFLOW_ID, externalId);

    const onboarding = await readOnboarding(onboardingId);
    const businesses = await readBusinessesByExternalId(externalId);

    expect(onboarding.status).toBe('approved');
    expect(businesses).toHaveLength(1);
    expect(businesses[0].organization_id).toBe(onboarding.organization_id);
    expect(onboarding.business_id).toBe(businesses[0].id);

    const read = await asAdmin(`/v1/admin/businesses/${businesses[0].id}`).expect(200);

    expect(read.body).toEqual({
      id: businesses[0].id,
      externalId,
      createdAt: expect.any(String),
    });

    const listed = await asAdmin(`/v1/admin/businesses/${businesses[0].id}/onboardings`).expect(
      200,
    );

    expect(listed.body.items).toEqual([
      expect.objectContaining({ id: onboardingId, status: 'approved' }),
    ]);
  });

  it('does not create the business before the create-business step is submitted', async () => {
    const externalId = newExternalId('pending');
    const onboardingId = await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    await submit(onboardingId, { fullName: 'Ada Lovelace' });

    expect((await readOnboarding(onboardingId)).business_id).toBeNull();
    expect(await readBusinessesByExternalId(externalId)).toHaveLength(0);
  });

  it.each([
    ['rejected', REJECTING_WORKFLOW_ID],
    ['invalid', INVALIDATING_WORKFLOW_ID],
  ])('keeps the business when the onboarding ends %s (b)', async (status, workflowId) => {
    const externalId = newExternalId(status);
    const onboardingId = await runToTheEnd(workflowId, externalId);

    const onboarding = await readOnboarding(onboardingId);
    const businesses = await readBusinessesByExternalId(externalId);

    expect(onboarding.status).toBe(status);
    expect(businesses).toHaveLength(1);
    expect(onboarding.business_id).toBe(businesses[0].id);
  });

  it('shows the outcome of a kept business onboarding on its onboardings read (b)', async () => {
    const externalId = newExternalId('listed');
    const onboardingId = await runToTheEnd(REJECTING_WORKFLOW_ID, externalId);
    const [business] = await readBusinessesByExternalId(externalId);

    const response = await asAdmin(`/v1/admin/businesses/${business.id}/onboardings`).expect(200);

    expect(response.body.items).toEqual([
      expect.objectContaining({
        id: onboardingId,
        workflowKey: REJECTING_WORKFLOW_ID,
        status: 'rejected',
      }),
    ]);
  });

  it('lets exactly one of two concurrent starts with the same businessExternalId through', async () => {
    const businessExternalId = newExternalId('concurrent');

    const responses = await Promise.all([
      start({ workflowId: APPROVING_WORKFLOW_ID, businessExternalId }),
      start({ workflowId: APPROVING_WORKFLOW_ID, businessExternalId }),
    ]);

    for (const response of responses) {
      if (response.status === 201) {
        createdOnboardingIds.add(response.body.onboardingId as string);
      }
    }

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe(
      'BUSINESS_EXTERNAL_ID_TAKEN',
    );
  });

  it('refuses a start that names a businessId (c)', async () => {
    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      businessId: randomUUID(),
    }).expect(400);

    expect(response.body.code).toBe('BUSINESS_ID_NOT_ACCEPTED');
  });

  it('refuses a businessExternalId on a workflow without the create-business step (d)', async () => {
    const response = await start({
      workflowId: PLAIN_WORKFLOW_ID,
      businessExternalId: newExternalId('plain'),
    }).expect(400);

    expect(response.body.code).toBe('BUSINESS_EXTERNAL_ID_NOT_ACCEPTED');
  });

  it('answers 409 to a second start with a businessExternalId already taken (e)', async () => {
    const externalId = newExternalId('taken');

    await runToTheEnd(APPROVING_WORKFLOW_ID, externalId);

    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      businessExternalId: externalId,
    }).expect(409);

    expect(response.body.code).toBe('BUSINESS_EXTERNAL_ID_TAKEN');
    expect(await readBusinessesByExternalId(externalId)).toHaveLength(1);
  });

  it('answers 409 at the create-business step when the external id was taken after the start, and creates nothing', async () => {
    const externalId = newExternalId('raced');
    const onboardingId = await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    await submit(onboardingId, { fullName: 'Ada Lovelace' }).expect((response) => {
      expect([200, 201]).toContain(response.status);
    });

    const { organization_id: organizationId } = await readOnboarding(onboardingId);

    // A business made elsewhere claims the id after the start check has passed.
    await query('INSERT INTO businesses (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      randomUUID(),
      organizationId,
      externalId,
    ]);

    const response = await submit(onboardingId, {});

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('BUSINESS_EXTERNAL_ID_TAKEN');

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.current_step).toBe('register');
    expect(onboarding.business_id).toBeNull();
    expect(await readBusinessesByExternalId(externalId)).toHaveLength(1);
  });

  it('answers 409 to a second start with a businessExternalId an unfinished onboarding already holds', async () => {
    const externalId = newExternalId('in-flight');

    await startOnboarding(APPROVING_WORKFLOW_ID, externalId);

    const response = await start({
      workflowId: APPROVING_WORKFLOW_ID,
      businessExternalId: externalId,
    }).expect(409);

    expect(response.body.code).toBe('BUSINESS_EXTERNAL_ID_TAKEN');
  });

  it('releases the claim on a businessExternalId when the onboarding ends rejected before the business exists', async () => {
    const externalId = newExternalId('released');
    const onboardingId = await startOnboarding(REVIEWED_WORKFLOW_ID, externalId);

    await http()
      .post(`/v1/onboardings/${onboardingId}/review/reject`)
      .set('Cookie', admin.cookie)
      .expect(200);

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.status).toBe('rejected');
    expect(onboarding.business_id).toBeNull();

    const second = await start({
      workflowId: REVIEWED_WORKFLOW_ID,
      businessExternalId: externalId,
    }).expect(201);

    createdOnboardingIds.add(second.body.onboardingId as string);
  });

  it('refuses to compile a workflow declaring a business and a customer', async () => {
    const response = await http()
      .post('/v1/admin/workflows/compile')
      .set('Cookie', admin.cookie)
      .send({
        id: 'create-business-and-customer-e2e',
        version: 1,
        initial: 'register_business',
        steps: [
          {
            name: 'register_business',
            type: 'create-business',
            edges: { success: 'register_customer' },
          },
          { name: 'register_customer', type: 'create-customer', edges: { success: 'finish' } },
          { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
        ],
      })
      .expect(400);

    expect(response.body).toMatchObject({ code: 'WORKFLOW_INVALID', reason: 'INVALID_VALUE' });
  });
});
