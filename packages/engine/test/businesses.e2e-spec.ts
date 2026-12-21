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

const WORKFLOW_ID = 'businesses-api-e2e';

describe('admin business API (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let admin: Operator;
  let manager: Operator;

  const createdOnboardingIds = new Set<string>();
  const createdBusinessIds = new Set<string>();
  // The volume is shared, so each run tags what it creates and removes exactly that.
  const runTag = randomUUID().slice(0, 8);
  const foreignOrganizationId = `e2e-org-${runTag}`;

  const externalId = (label: string): string => `e2e-${runTag}-${label}`;

  const writeWorkflows = (directory: string) => {
    const document = {
      id: WORKFLOW_ID,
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
        { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
      ],
    };

    writeFileSync(path.join(directory, `${document.id}.workflow.json`), JSON.stringify(document));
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

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  /** Creates a business the way an integrator does: a workflow run to its create-business step. */
  const createBusiness = async (value: string): Promise<{ id: string; onboardingId: string }> => {
    const started = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({ workflowId: WORKFLOW_ID, businessExternalId: value })
      .expect(201);
    const onboardingId = started.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);
    await submit(onboardingId, { fullName: 'Ada Lovelace' });
    await submit(onboardingId, {});

    const [business] = await query<{ id: string }>(
      'SELECT id FROM businesses WHERE external_id = $1',
      [value],
    );

    expect(business).toBeDefined();
    createdBusinessIds.add(business.id);

    return { id: business.id, onboardingId };
  };

  const insertForeignBusiness = async (value: string): Promise<string> => {
    const id = randomUUID();

    await query(
      `INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())
       ON CONFLICT ("id") DO NOTHING`,
      [foreignOrganizationId, `E2E ${runTag}`, foreignOrganizationId],
    );
    await query('INSERT INTO businesses (id, organization_id, external_id) VALUES ($1, $2, $3)', [
      id,
      foreignOrganizationId,
      value,
    ]);

    return id;
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-businesses-workflows-'));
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

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      // Onboardings go first: they hold the foreign key to the businesses, and the businesses hold
      // a RESTRICT key to the organization, so the test-owned organization goes last.
      await dataSource.query('DELETE FROM businesses WHERE id = ANY($1::uuid[])', [
        Array.from(createdBusinessIds),
      ]);
      await dataSource.query('DELETE FROM businesses WHERE organization_id = $1', [
        foreignOrganizationId,
      ]);
      await dataSource.query('DELETE FROM auth."organization" WHERE id = $1', [
        foreignOrganizationId,
      ]);

      await deleteConsumerApiKeys(app);
      await deleteOperators(app);

      // Startup published this throwaway workflow into the shared workflows table.
      await dataSource.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('finds a business by its external ID, and nothing for an unknown value (AC4)', async () => {
    const value = externalId('find');
    const { id } = await createBusiness(value);

    const found = await asAdmin(
      `/v1/admin/businesses?externalId=${encodeURIComponent(value)}`,
    ).expect(200);

    expect(found.body.items).toEqual([{ id, externalId: value, createdAt: expect.any(String) }]);

    const empty = await asAdmin(
      `/v1/admin/businesses?externalId=${encodeURIComponent(externalId('unknown'))}`,
    ).expect(200);

    expect(empty.body.items).toEqual([]);
  });

  it("answers 404 to another organization's business, and keeps it out of the filter (AC6)", async () => {
    const foreignValue = externalId('foreign');
    const foreignId = await insertForeignBusiness(foreignValue);

    const byValue = await asAdmin(
      `/v1/admin/businesses?externalId=${encodeURIComponent(foreignValue)}`,
    ).expect(200);

    expect(byValue.body.items).toEqual([]);

    const byId = await asAdmin(`/v1/admin/businesses/${foreignId}`).expect(404);

    expect(byId.body.code).toBe('BUSINESS_NOT_FOUND');

    const onboardings = await asAdmin(`/v1/admin/businesses/${foreignId}/onboardings`).expect(404);

    expect(onboardings.body.code).toBe('BUSINESS_NOT_FOUND');
  });

  it('answers 404 to an unknown id and 400 to one that is not a UUID', async () => {
    const unknown = await asAdmin(`/v1/admin/businesses/${randomUUID()}`).expect(404);

    expect(unknown.body.code).toBe('BUSINESS_NOT_FOUND');

    await asAdmin(`/v1/admin/businesses/${randomUUID()}/onboardings`).expect(404);
    await asAdmin('/v1/admin/businesses/not-a-uuid').expect(400);
  });

  it('answers 401 without a session and lets a manager read', async () => {
    const { id } = await createBusiness(externalId('roles'));

    const unauthenticated = await http().get(`/v1/admin/businesses/${id}`).expect(401);

    expect(unauthenticated.body.code).toBe('ADMIN_SESSION_REQUIRED');
    await http().get('/v1/admin/businesses').expect(401);

    await asAdmin(`/v1/admin/businesses/${id}`, manager).expect(200);
    await asAdmin('/v1/admin/businesses', manager).expect(200);
  });
});
