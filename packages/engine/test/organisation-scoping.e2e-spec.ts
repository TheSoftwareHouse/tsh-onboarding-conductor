import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import { ensureAgreementPublishedAs } from './agreements.support';
import {
  CONSUMER_API_KEY_HEADER,
  createConsumerApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';

const PREFIX = 'scoping-e2e';
/** Shipped as a file in the users directory, so every organisation holds it. */
const FILE_WORKFLOW_ID = `${PREFIX}-flow`;
const BUSINESS_WORKFLOW_ID = `${PREFIX}-business-flow`;
const BUILT_IN_WORKFLOW_ID = 'eu-b2c-individual-kyc-eea';
const DRAFT_A = `${PREFIX}-draft-a`;
const PUBLISHED_A = `${PREFIX}-published-a`;
const DRAFT_B = `${PREFIX}-draft-b`;
const SHARED_DRAFT = `${PREFIX}-draft-shared`;
const CONNECTOR_A = `${PREFIX}-connector-a`;
const COMPILE_DUPLICATE = `${PREFIX}-compile-duplicate`;
const SOURCE_KEY = `${PREFIX}-source-key`;
const AGREEMENT_A = `${PREFIX}-terms-a`;
const AGREEMENT_B = `${PREFIX}-terms-b`;
const SHARED_AGREEMENT = `${PREFIX}-terms-shared`;
const AGREEMENT_TYPE = 'terms_and_conditions';

const flowDocument = {
  id: FILE_WORKFLOW_ID,
  version: 1,
  initial: 'collect_name',
  steps: [
    {
      name: 'collect_name',
      type: 'form',
      config: { fields: { fullName: { type: 'text', required: true } } },
      edges: { success: 'register_customer' },
    },
    { name: 'register_customer', type: 'create-customer', edges: { success: 'finish' } },
    { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
  ],
};

const businessFlowDocument = {
  ...flowDocument,
  id: BUSINESS_WORKFLOW_ID,
  steps: [
    { ...flowDocument.steps[0], edges: { success: 'register_business' } },
    { name: 'register_business', type: 'create-business', edges: { success: 'finish' } },
    flowDocument.steps[2],
  ],
};

const draftDocument = (id: string) => ({
  id,
  version: 1,
  name: id,
  initial: 'collect_email',
  steps: [
    {
      name: 'collect_email',
      type: 'form',
      config: { fields: { email: { type: 'text', required: true } } },
      edges: { success: 'approved' },
    },
    { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
  ],
});

/** One custom step bound to the `mock_kyc_1` adapter, with a connector `sourceKey`. */
const connectorDocument = (id: string) => ({
  id,
  version: 1,
  name: id,
  initial: 'verify',
  steps: [
    {
      name: 'verify',
      type: 'custom',
      config: {
        status: 'awaiting_user',
        data: { email: { type: 'text', required: true, validation: { format: 'email' } } },
        connectors: [
          {
            name: 'mock_kyc_1',
            id: 'mock_kyc_1',
            type: 'kyc',
            order: 1,
            fieldMapping: { email: 'email' },
            config: { sourceKey: SOURCE_KEY },
          },
        ],
        transitions: [{ status: 'success', target: 'done' }],
      },
    },
    {
      name: 'done',
      type: 'custom',
      config: { status: 'approved', data: {}, transitions: [] },
    },
  ],
});

const writeWorkflowFiles = (directory: string): void => {
  for (const document of [flowDocument, businessFlowDocument]) {
    writeFileSync(path.join(directory, `${document.id}.workflow.json`), JSON.stringify(document));
  }
};

/** Removes everything the flow workflow's onboardings left behind, then the workflow rows. */
async function deleteFlowData(dataSource: DataSource, onboardingIds: string[]): Promise<void> {
  if (onboardingIds.length > 0) {
    await dataSource.query(
      'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
      [onboardingIds],
    );
    await dataSource.query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [
      onboardingIds,
    ]);
    await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [onboardingIds]);
  }
}

describe('Organisation scoping (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let operatorA: Operator;
  let operatorB: Operator;
  let superadmin: Operator;
  let keyA: ConsumerApiKey;
  let keyB: ConsumerApiKey;
  let organizationA: string;
  let organizationB: string;

  const onboardingIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const as = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: Operator) =>
    http()[method](url).set('Cookie', who.cookie);
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const setActive = (who: Operator, organizationId: string) =>
    http()
      .post('/v1/auth/organization/set-active')
      .set('Cookie', who.cookie)
      .set('Origin', process.env.ADMIN_PANEL_ORIGIN as string)
      .send({ organizationId })
      .expect(200);

  const publishDraft = (who: Operator, id: string) =>
    as('post', '/v1/admin/workflows', who).send(draftDocument(id)).expect(201);

  /** Starts one customer-creating and one business-creating onboarding with a key and runs each through its create step. */
  const startFlow = async (
    key: ConsumerApiKey,
    label: string,
  ): Promise<{
    onboardingId: string;
    businessOnboardingId: string;
    customerExternalId: string;
    businessExternalId: string;
  }> => {
    const customerExternalId = `${PREFIX}-${runTag}-c-${label}`;
    const businessExternalId = `${PREFIX}-${runTag}-b-${label}`;
    const run = async (body: Record<string, string>): Promise<string> => {
      const started = await http()
        .post('/v1/onboardings')
        .set(CONSUMER_API_KEY_HEADER, key.key)
        .send(body)
        .expect(201);
      const onboardingId = started.body.onboardingId as string;

      onboardingIds.push(onboardingId);

      for (const step of [{ fullName: 'Ada Lovelace' }, {}]) {
        await http()
          .post(`/v1/onboardings/${onboardingId}/submit`)
          .set(CONSUMER_API_KEY_HEADER, key.key)
          .set('Content-Type', 'application/json')
          .send(JSON.stringify(step))
          .expect(201);
      }

      return onboardingId;
    };

    return {
      onboardingId: await run({ workflowId: FILE_WORKFLOW_ID, customerExternalId }),
      businessOnboardingId: await run({ workflowId: BUSINESS_WORKFLOW_ID, businessExternalId }),
      customerExternalId,
      businessExternalId,
    };
  };

  /** A response's body with every occurrence of `from` replaced by `to`, so two ids compare equal. */
  const withId = (response: request.Response, from: string, to: string): unknown =>
    JSON.parse(JSON.stringify(response.body).split(from).join(to));

  let flowA: Awaited<ReturnType<typeof startFlow>>;
  let flowB: Awaited<ReturnType<typeof startFlow>>;
  let customerIdA: string;
  let businessIdA: string;

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-organisation-scoping-workflows-'));
    writeWorkflowFiles(workflowsDir);

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);

    // Both organisations are created after the app booted, through better-auth.
    operatorA = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
    operatorB = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
    organizationA = operatorA.organizationId as string;
    organizationB = operatorB.organizationId as string;
    superadmin = await createOperator(app, {
      platformRole: 'superadmin',
      twoFactor: true,
      activeOrganizationId: organizationA,
    });
    keyA = await createConsumerApiKey(app, operatorA);
    keyB = await createConsumerApiKey(app, operatorB);

    await publishDraft(operatorA, DRAFT_A);
    await publishDraft(operatorA, PUBLISHED_A);
    await as('post', `/v1/admin/workflows/${PUBLISHED_A}/versions/1/publish`, operatorA).expect(
      200,
    );
    await as('post', '/v1/admin/workflows', operatorA)
      .send(connectorDocument(CONNECTOR_A))
      .expect(201);
    await as('post', `/v1/admin/workflows/${CONNECTOR_A}/versions/1/publish`, operatorA).expect(
      200,
    );
    await publishDraft(operatorB, DRAFT_B);
    await publishDraft(operatorA, SHARED_DRAFT);
    await publishDraft(operatorB, SHARED_DRAFT);

    await ensureAgreementPublishedAs(app, operatorA, AGREEMENT_A, AGREEMENT_TYPE);
    await ensureAgreementPublishedAs(app, operatorB, AGREEMENT_B, AGREEMENT_TYPE);
    await ensureAgreementPublishedAs(app, operatorA, SHARED_AGREEMENT, AGREEMENT_TYPE);
    await ensureAgreementPublishedAs(app, operatorB, SHARED_AGREEMENT, AGREEMENT_TYPE);

    flowA = await startFlow(keyA, 'a');
    flowB = await startFlow(keyB, 'b');

    [{ id: customerIdA }] = await query<{ id: string }>(
      'SELECT id FROM customers WHERE external_id = $1',
      [flowA.customerExternalId],
    );
    [{ id: businessIdA }] = await query<{ id: string }>(
      'SELECT id FROM businesses WHERE external_id = $1',
      [flowA.businessExternalId],
    );
  }, 120000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      await deleteFlowData(dataSource, onboardingIds);
      await deleteConsumerApiKeys(app);
      await deleteOperators(app);
      // Startup published the flow into every organisation, including ones other suites left.
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [
        [FILE_WORKFLOW_ID, BUSINESS_WORKFLOW_ID],
      ]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  describe('AC1: lists show only the current organisation', () => {
    it('lists each organisation its own workflows', async () => {
      const list = async (who: Operator) =>
        (
          await as('get', `/v1/admin/workflows?search=${PREFIX}&limit=100`, who).expect(200)
        ).body.items
          .map((item: { workflowId: string }) => item.workflowId)
          .sort();

      expect(await list(operatorA)).toEqual(
        [
          DRAFT_A,
          PUBLISHED_A,
          CONNECTOR_A,
          FILE_WORKFLOW_ID,
          BUSINESS_WORKFLOW_ID,
          SHARED_DRAFT,
        ].sort(),
      );
      expect(await list(operatorB)).toEqual(
        [DRAFT_B, FILE_WORKFLOW_ID, BUSINESS_WORKFLOW_ID, SHARED_DRAFT].sort(),
      );
    });

    it('lists each organisation its own agreements', async () => {
      const list = async (who: Operator) =>
        (await as('get', '/v1/admin/agreements?limit=100', who).expect(200)).body.items
          .map((item: { key: string }) => item.key)
          .sort();

      expect(await list(operatorA)).toEqual([AGREEMENT_A, SHARED_AGREEMENT].sort());
      expect(await list(operatorB)).toEqual([AGREEMENT_B, SHARED_AGREEMENT].sort());
    });

    it('lists each organisation its own onboardings, customers and businesses', async () => {
      const ids = async (who: Operator, url: string, field: string) =>
        (await as('get', url, who).expect(200)).body.items
          .map((item: Record<string, string>) => item[field])
          .sort();

      expect(await ids(operatorA, '/v1/onboardings?limit=100', 'onboardingId')).toEqual(
        [flowA.onboardingId, flowA.businessOnboardingId].sort(),
      );
      expect(await ids(operatorB, '/v1/onboardings?limit=100', 'onboardingId')).toEqual(
        [flowB.onboardingId, flowB.businessOnboardingId].sort(),
      );
      expect(await ids(operatorA, '/v1/admin/customers?limit=100', 'externalId')).toEqual([
        flowA.customerExternalId,
      ]);
      expect(await ids(operatorB, '/v1/admin/customers?limit=100', 'externalId')).toEqual([
        flowB.customerExternalId,
      ]);
      expect(await ids(operatorA, '/v1/admin/businesses?limit=100', 'externalId')).toEqual([
        flowA.businessExternalId,
      ]);
      expect(await ids(operatorB, '/v1/admin/businesses?limit=100', 'externalId')).toEqual([
        flowB.businessExternalId,
      ]);
    });

    it('follows a superadmin who switches organisation', async () => {
      const onboardings = async () =>
        (await as('get', '/v1/onboardings?limit=100', superadmin).expect(200)).body.items
          .map((item: { onboardingId: string }) => item.onboardingId)
          .sort();
      const pair = (flow: typeof flowA) => [flow.onboardingId, flow.businessOnboardingId].sort();

      expect(await onboardings()).toEqual(pair(flowA));

      await setActive(superadmin, organizationB);
      expect(await onboardings()).toEqual(pair(flowB));

      await setActive(superadmin, organizationA);
      expect(await onboardings()).toEqual(pair(flowA));
    });

    it('gives an organisation created after boot the file workflows', async () => {
      for (const who of [operatorA, operatorB]) {
        const response = await as('get', `/v1/admin/workflows?search=${FILE_WORKFLOW_ID}`, who);
        const builtIn = await as('get', `/v1/admin/workflows/${BUILT_IN_WORKFLOW_ID}`, who);

        expect(response.status).toBe(200);
        expect(response.body.items.map((item: { workflowId: string }) => item.workflowId)).toEqual([
          FILE_WORKFLOW_ID,
        ]);
        expect(builtIn.status).toBe(200);
      }
    });
  });

  describe('AC2: creation lands in the right organisation', () => {
    it('stores a draft in the session organisation, the same key in both', async () => {
      const rows = await query<{ key: string; organization_id: string }>(
        'SELECT key, organization_id FROM workflows WHERE key = ANY($1::text[])',
        [[DRAFT_A, PUBLISHED_A, DRAFT_B, SHARED_DRAFT]],
      );
      const pairs = rows.map((row) => `${row.key}@${row.organization_id}`).sort();

      expect(pairs).toEqual(
        [
          `${DRAFT_A}@${organizationA}`,
          `${PUBLISHED_A}@${organizationA}`,
          `${DRAFT_B}@${organizationB}`,
          `${SHARED_DRAFT}@${organizationA}`,
          `${SHARED_DRAFT}@${organizationB}`,
        ].sort(),
      );
    });

    it('stores an agreement version in the session organisation, the same key in both', async () => {
      const rows = await query<{ key: string; organization_id: string }>(
        'SELECT key, organization_id FROM agreements WHERE key = ANY($1::text[])',
        [[AGREEMENT_A, AGREEMENT_B, SHARED_AGREEMENT]],
      );
      const pairs = [...new Set(rows.map((row) => `${row.key}@${row.organization_id}`))].sort();

      expect(pairs).toEqual(
        [
          `${AGREEMENT_A}@${organizationA}`,
          `${AGREEMENT_B}@${organizationB}`,
          `${SHARED_AGREEMENT}@${organizationA}`,
          `${SHARED_AGREEMENT}@${organizationB}`,
        ].sort(),
      );
    });

    it("stores a consumer-started onboarding, customer and business in the key's organisation", async () => {
      const organizationOf = async (table: string, column: string, value: string) =>
        (
          await query<{ organization_id: string }>(
            `SELECT organization_id FROM ${table} WHERE ${column} = $1`,
            [value],
          )
        ).map((row) => row.organization_id);

      expect(await organizationOf('onboardings', 'id', flowA.onboardingId)).toEqual([
        organizationA,
      ]);
      expect(await organizationOf('onboardings', 'id', flowB.onboardingId)).toEqual([
        organizationB,
      ]);
      expect(await organizationOf('customers', 'external_id', flowA.customerExternalId)).toEqual([
        organizationA,
      ]);
      expect(await organizationOf('businesses', 'external_id', flowB.businessExternalId)).toEqual([
        organizationB,
      ]);
    });

    it('starts a workflow only the other organisation has as an unknown workflow', async () => {
      const response = await http()
        .post('/v1/onboardings')
        .set(CONSUMER_API_KEY_HEADER, keyB.key)
        .send({ workflowId: DRAFT_A });
      const unknown = await http()
        .post('/v1/onboardings')
        .set(CONSUMER_API_KEY_HEADER, keyB.key)
        .send({ workflowId: `${PREFIX}-unknown` });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe('WORKFLOW_NOT_FOUND');
      expect(withId(response, DRAFT_A, 'X')).toEqual(withId(unknown, `${PREFIX}-unknown`, 'X'));
    });
  });

  describe("AC3: another organisation's record is not found", () => {
    /** Organisation B asks for something only A holds, and for the same thing under an unknown id. */
    type Probe = {
      name: string;
      method: 'get' | 'post' | 'put' | 'patch' | 'delete';
      foreign: string;
      unknown: string;
      body?: unknown;
      /** The status the owner gets on the same URL; reads default to 200. */
      ownerStatus?: number;
    };

    const unknownId = randomUUID();
    const unknownKey = `${PREFIX}-unknown-${runTag}`;
    const buildProbes = (
      flow: { onboardingId: string },
      customerId: string,
      businessId: string,
    ): Probe[] => [
      ...[
        ['', ''],
        ['/transitions', ''],
        ['/agreements', ''],
      ].map(([suffix]) => ({
        name: `GET onboarding${suffix}`,
        method: 'get' as const,
        foreign: `/v1/onboardings/${flow.onboardingId}${suffix}`,
        unknown: `/v1/onboardings/${unknownId}${suffix}`,
      })),
      {
        name: 'review onboarding',
        method: 'post',
        foreign: `/v1/onboardings/${flow.onboardingId}/review/approve`,
        unknown: `/v1/onboardings/${unknownId}/review/approve`,
      },
      {
        name: 'reconcile onboarding',
        method: 'post',
        foreign: `/v1/onboardings/${flow.onboardingId}/pending-connector/reconcile`,
        unknown: `/v1/onboardings/${unknownId}/pending-connector/reconcile`,
      },
      ...['', '/onboardings', '/agreements', '/data'].map((suffix) => ({
        name: `GET customer${suffix}`,
        method: 'get' as const,
        foreign: `/v1/admin/customers/${customerId}${suffix}`,
        unknown: `/v1/admin/customers/${unknownId}${suffix}`,
      })),
      {
        name: 'PATCH customer',
        method: 'patch',
        foreign: `/v1/admin/customers/${customerId}`,
        unknown: `/v1/admin/customers/${unknownId}`,
        body: { externalId: `${PREFIX}-${runTag}-changed` },
      },
      ...['', '/onboardings'].map((suffix) => ({
        name: `GET business${suffix}`,
        method: 'get' as const,
        foreign: `/v1/admin/businesses/${businessId}${suffix}`,
        unknown: `/v1/admin/businesses/${unknownId}${suffix}`,
      })),
      ...['', '/versions', '/versions/1', '/versions/1/document'].map((suffix) => ({
        name: `GET workflow${suffix}`,
        method: 'get' as const,
        foreign: `/v1/admin/workflows/${PUBLISHED_A}${suffix}`,
        unknown: `/v1/admin/workflows/${unknownKey}${suffix}`,
      })),
      {
        name: 'replace draft',
        method: 'put',
        foreign: `/v1/admin/workflows/${DRAFT_A}/versions/1`,
        unknown: `/v1/admin/workflows/${unknownKey}/versions/1`,
        body: draftDocument(DRAFT_A),
      },
      {
        name: 'publish draft',
        method: 'post',
        foreign: `/v1/admin/workflows/${DRAFT_A}/versions/1/publish`,
        unknown: `/v1/admin/workflows/${unknownKey}/versions/1/publish`,
      },
      {
        name: 'delete draft',
        method: 'delete',
        foreign: `/v1/admin/workflows/${DRAFT_A}/versions/1`,
        unknown: `/v1/admin/workflows/${unknownKey}/versions/1`,
      },
      {
        name: 'select step connector',
        method: 'put',
        foreign: `/v1/admin/workflows/${CONNECTOR_A}/steps/verify/connector`,
        unknown: `/v1/admin/workflows/${unknownKey}/steps/verify/connector`,
        body: { connectorId: 'mock_kyc_2', scope: 'version', version: 1 },
        ownerStatus: 200,
      },
      {
        name: 'clear step connector',
        method: 'delete',
        foreign: `/v1/admin/workflows/${CONNECTOR_A}/steps/verify/connector?scope=version&version=1`,
        unknown: `/v1/admin/workflows/${unknownKey}/steps/verify/connector?scope=version&version=1`,
        ownerStatus: 204,
      },
      ...['versions', 'workflows'].map((suffix) => ({
        name: `GET agreement ${suffix}`,
        method: 'get' as const,
        foreign: `/v1/admin/agreements/${AGREEMENT_A}/${suffix}`,
        unknown: `/v1/admin/agreements/${unknownKey}/${suffix}`,
      })),
    ];

    const probeCount = buildProbes({ onboardingId: '' }, '', '').length;

    it.each(Array.from({ length: probeCount }, (_, index) => index))(
      'answers probe %i exactly as an unknown one',
      async (index) => {
        const probe = buildProbes(flowA, customerIdA, businessIdA)[index];
        const send = (url: string, who = operatorB) => {
          const test = as(probe.method, url, who);

          return probe.body === undefined ? test : test.send(probe.body as object);
        };
        const foreign = await send(probe.foreign);
        const unknown = await send(probe.unknown);

        expect({ name: probe.name, status: foreign.status }).toEqual({
          name: probe.name,
          status: 404,
        });
        expect(unknown.status).toBe(404);

        // The owner succeeding on the same URL proves it is a real route, not a mistyped one.
        const ownerStatus = probe.ownerStatus ?? (probe.method === 'get' ? 200 : undefined);

        if (ownerStatus !== undefined) {
          const owner = await send(probe.foreign, operatorA);

          expect({ name: probe.name, status: owner.status }).toEqual({
            name: probe.name,
            status: ownerStatus,
          });
        }

        const foreignId = probe.foreign
          .split('/')
          .find((part) => part.includes(PREFIX) || /^[0-9a-f-]{36}$/.test(part)) as string;
        const unknownPart = probe.unknown
          .split('/')
          .find((part) => part.includes(PREFIX) || /^[0-9a-f-]{36}$/.test(part)) as string;

        expect(withId(foreign, foreignId, 'X')).toEqual(withId(unknown, unknownPart, 'X'));
      },
    );

    it("leaves organisation A's records untouched by the refused writes", async () => {
      const [customer] = await query<{ external_id: string }>(
        'SELECT external_id FROM customers WHERE id = $1',
        [customerIdA],
      );
      const [{ count }] = await query<{ count: string }>(
        'SELECT count(*) FROM workflow_versions wv JOIN workflows w USING (workflow_id) WHERE w.key = $1 AND w.organization_id = $2',
        [DRAFT_A, organizationA],
      );
      const state = await as('get', `/v1/onboardings/${flowA.onboardingId}`, operatorA).expect(200);

      expect(customer.external_id).toBe(flowA.customerExternalId);
      expect(count).toBe('1');
      expect(state.body.onboardingId).toBe(flowA.onboardingId);
    });

    it("leaves another organisation's onboardings out of the export", async () => {
      const exportAs = async (who: Operator) =>
        (
          await as('get', '/v1/onboardings/export', who)
            .buffer(true)
            .parse((response, callback) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('end', () => callback(null, Buffer.concat(chunks)));
            })
            .expect(200)
        ).body.toString('utf8') as string;
      const csvB = await exportAs(operatorB);

      for (const id of [flowB.onboardingId, flowB.businessOnboardingId]) {
        expect(csvB).toContain(id);
      }

      for (const id of [flowA.onboardingId, flowA.businessOnboardingId]) {
        expect(csvB).not.toContain(id);
      }
    });

    it('lets a sourceKey repeat across organisations but not within one', async () => {
      const compile = (who: Operator) =>
        as('post', '/v1/admin/workflows/compile', who).send(connectorDocument(COMPILE_DUPLICATE));
      const inB = await compile(operatorB);
      const inA = await compile(operatorA);

      expect(inB.status).toBe(200);
      expect(inA.status).toBe(409);
      expect(inA.body).toMatchObject({
        code: 'WORKFLOW_SOURCE_KEY_CONFLICT',
        sourceKey: SOURCE_KEY,
        conflictingWorkflowId: CONNECTOR_A,
      });
    });

    it("changes one organisation's settings without touching the other's", async () => {
      const localRecord = async (who: Operator) =>
        (await as('get', '/v1/admin/organization/settings', who).expect(200)).body.localRecord;
      const before = await localRecord(operatorA);
      const changed = before === 'essentials' ? 'full' : 'essentials';

      await as('patch', '/v1/admin/organization/settings', operatorB)
        .send({ localRecord: changed })
        .expect(200);

      expect(await localRecord(operatorB)).toBe(changed);
      expect(await localRecord(operatorA)).toBe(before);
    });

    it("refuses a consumer key on another organisation's onboarding as unknown", async () => {
      const foreign = await http()
        .get(`/v1/onboardings/${flowA.onboardingId}/state`)
        .set(CONSUMER_API_KEY_HEADER, keyB.key);
      const unknown = await http()
        .get(`/v1/onboardings/${unknownId}/state`)
        .set(CONSUMER_API_KEY_HEADER, keyB.key);

      expect(foreign.status).toBe(404);
      expect(withId(foreign, flowA.onboardingId, 'X')).toEqual(withId(unknown, unknownId, 'X'));
    });
  });
});

describe('Organisation scoping with admin auth off (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let dataSource: DataSource;
  const draftId = `${PREFIX}-off-draft`;
  const onboardingIds: string[] = [];

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-organisation-scoping-off-'));
    writeWorkflowFiles(workflowsDir);

    process.env.ADMIN_AUTH_ENABLED = 'false';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;

    // The auth-on suite above already loaded the app module with its own setting, so this one
    // loads a fresh module graph, framework included.
    let moduleFixture!: TestingModule;
    let isolatedDataSource!: typeof DataSource;

    await jest.isolateModulesAsync(async () => {
      const { Test: IsolatedTest } = await import('@nestjs/testing');
      const { AppModule } = await import('../src/app.module');

      ({ DataSource: isolatedDataSource } = await import('typeorm'));

      moduleFixture = await IsolatedTest.createTestingModule({ imports: [AppModule] }).compile();
    });

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);
    dataSource = app.get(isolatedDataSource);
  }, 60000);

  afterAll(async () => {
    if (dataSource) {
      await deleteFlowData(dataSource, onboardingIds);
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [
        [draftId, FILE_WORKFLOW_ID, BUSINESS_WORKFLOW_ID],
      ]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('acts on the default organisation', async () => {
    const [{ id: defaultOrganizationId }] = await dataSource.query<{ id: string }[]>(
      'SELECT id FROM auth."organization" ORDER BY "createdAt", id LIMIT 1',
    );
    const http = () => request(getApp().getHttpServer());

    await http().post('/v1/admin/workflows').send(draftDocument(draftId)).expect(201);

    const listed = await http().get(`/v1/admin/workflows?search=${draftId}`).expect(200);
    const [stored] = await dataSource.query<{ organization_id: string }[]>(
      'SELECT organization_id FROM workflows WHERE key = $1',
      [draftId],
    );

    expect(listed.body.items.map((item: { workflowId: string }) => item.workflowId)).toEqual([
      draftId,
    ]);
    expect(stored.organization_id).toBe(defaultOrganizationId);

    const started = await http()
      .post('/v1/onboardings')
      .send({ workflowId: FILE_WORKFLOW_ID })
      .expect(201);

    onboardingIds.push(started.body.onboardingId);

    const [onboarding] = await dataSource.query<{ organization_id: string }[]>(
      'SELECT organization_id FROM onboardings WHERE id = $1',
      [started.body.onboardingId],
    );
    const read = await http().get(`/v1/onboardings/${started.body.onboardingId}`);

    expect(onboarding.organization_id).toBe(defaultOrganizationId);
    expect(read.status).toBe(200);
  });
});
