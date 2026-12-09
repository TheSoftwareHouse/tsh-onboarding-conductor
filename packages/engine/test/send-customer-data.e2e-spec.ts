import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'send-customer-data-e2e';
const CONNECTOR_ID = 'http_customer_data';
const AUTHORIZATION = 'Bearer e2e-send-customer-data-token';
const SHORT_TIMEOUT_MS = 300;
const HANG_MS = 1500;

type Behaviour = 'ok' | 'unavailable' | 'hang';

type CapturedRequest = {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
};

type DeliveryRow = { step_name: string; connector_id: string; customer_id: string };
type AuditRow = { action: string; metadata: Record<string, unknown> };

const sendWorkflow = (id: string, steps: Record<string, unknown>[]) => ({
  id,
  version: 1,
  initial: steps[0].name,
  steps,
});

const formStep = {
  name: 'collect_name',
  type: 'form',
  config: { fields: { fullName: { type: 'text', required: true } } },
  edges: { success: 'register' },
};
const createStep = { name: 'register', type: 'create-customer', edges: { success: 'send' } };
const sendStep = {
  name: 'send',
  type: 'send-customer-data',
  config: { connector: { fieldMapping: { name: 'fullName' } } },
  edges: { success: 'approved' },
};
const approvedStep = { name: 'approved', type: 'terminal', config: { outcome: 'approved' } };

describe('send-customer-data (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let consumerServer: Server | undefined;
  let consumerUrl: string;
  let workflowsDir: string;
  let operator: Operator;

  let behaviour: Behaviour = 'ok';
  const capturedRequests: CapturedRequest[] = [];
  const createdOnboardingIds = new Set<string>();
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];

  const readRawRequestBody = async (incoming: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = [];

    for await (const chunk of incoming) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    return Buffer.concat(chunks).toString('utf8');
  };

  const startConsumerServer = async (): Promise<string> =>
    new Promise((resolve, reject) => {
      consumerServer = createServer((incoming: IncomingMessage, response: ServerResponse) => {
        void readRawRequestBody(incoming).then((rawBody) => {
          capturedRequests.push({
            method: incoming.method ?? '',
            path: new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname,
            headers: incoming.headers,
            body: JSON.parse(rawBody) as Record<string, unknown>,
          });

          if (behaviour === 'hang') {
            // Answers only after the engine has given up, so the connection closes cleanly.
            setTimeout(() => response.end('{}'), HANG_MS);
            return;
          }

          response.statusCode = behaviour === 'ok' ? 200 : 503;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ status: behaviour }));
        });
      });

      consumerServer.once('error', reject);
      consumerServer.listen(0, '127.0.0.1', () => {
        const address = consumerServer?.address();

        if (!address || typeof address === 'string') {
          reject(new Error('Unable to resolve consumer server address'));
          return;
        }

        resolve(`http://127.0.0.1:${address.port}`);
      });
    });

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const startOnboarding = async (): Promise<string> => {
    const externalId = `e2e-${runTag}-${externalIds.length}`;

    externalIds.push(externalId);

    const response = await http()
      .post('/v1/onboardings')
      .send({ workflowId: WORKFLOW_ID, customerExternalId: externalId })
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  const submitOk = async (onboardingId: string, body: Record<string, unknown>) => {
    const response = await submit(onboardingId, body);

    expect([200, 201]).toContain(response.status);

    return response;
  };

  /** Starts an onboarding and brings it to the sending step, customer created. */
  const startAtSendStep = async (): Promise<string> => {
    const onboardingId = await startOnboarding();

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});

    return onboardingId;
  };

  const readOnboarding = async (onboardingId: string) => {
    const [row] = await query<{ customer_id: string | null; status: string; step: string }>(
      'SELECT customer_id, status, current_step AS step FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  const readDeliveries = (onboardingId: string) =>
    query<DeliveryRow>(
      'SELECT step_name, connector_id, customer_id FROM customer_data_deliveries WHERE onboarding_id = $1',
      [onboardingId],
    );

  const readAudit = (onboardingId: string, action: string) =>
    query<AuditRow>(
      'SELECT action, metadata FROM audit_log WHERE resource_id = $1 AND action = $2 ORDER BY occurred_at, id',
      [onboardingId, action],
    );

  /** The failure audit is written without being awaited by the submit, so the row is polled for. */
  const waitForAudit = async (onboardingId: string, action: string): Promise<AuditRow[]> => {
    const deadline = Date.now() + 5000;

    for (;;) {
      const rows = await readAudit(onboardingId, action);

      if (rows.length > 0 || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  beforeAll(async () => {
    consumerUrl = await startConsumerServer();

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-send-customer-data-workflows-'));
    writeFileSync(
      path.join(workflowsDir, `${WORKFLOW_ID}.workflow.json`),
      JSON.stringify(sendWorkflow(WORKFLOW_ID, [formStep, createStep, sendStep, approvedStep])),
    );

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;
    // The lowest value the config accepts, so the hanging endpoint is cut off quickly.
    process.env.HTTP_CONNECTOR_TIMEOUT_MS = String(SHORT_TIMEOUT_MS);

    const { AppModule } = await import('../src/app.module');

    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false, limit: '2mb' });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);

    await getApp().get(DataSource).query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
    operator = await createOperator(getApp(), { platformRole: 'superadmin', twoFactor: true });

    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .set('Cookie', operator.cookie)
      .send({ settings: { url: `${consumerUrl}/customers`, authorizationHeader: AUTHORIZATION } })
      .expect(200);
  }, 60000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        await dataSource.query(
          'DELETE FROM customer_data_deliveries WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [ids]);
        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await dataSource.query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
      await dataSource.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
      await deleteOperators(app);
    }

    await app?.close();

    if (consumerServer?.listening) {
      consumerServer.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        consumerServer?.close((error) => (error ? reject(error) : resolve()));
      });
    }

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    capturedRequests.length = 0;
    behaviour = 'ok';
  });

  it('delivers the mapped data and moves on when the endpoint answers 200', async () => {
    const onboardingId = await startAtSendStep();

    await submitOk(onboardingId, {});

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.status).toBe('approved');
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]).toMatchObject({ method: 'POST', path: '/customers' });
    expect(capturedRequests[0].headers['idempotency-key']).toBe(`${onboardingId}:send`);
    expect(capturedRequests[0].headers.authorization).toBe(AUTHORIZATION);
    expect(capturedRequests[0].body).toEqual({
      onboardingId,
      customerId: onboarding.customer_id,
      externalId: externalIds[externalIds.length - 1],
      data: { name: 'Ada Lovelace' },
    });

    expect(await readDeliveries(onboardingId)).toEqual([
      { step_name: 'send', connector_id: CONNECTOR_ID, customer_id: onboarding.customer_id },
    ]);
    const audit = await readAudit(onboardingId, 'customer_data.delivered');

    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ stepName: 'send', connectorId: CONNECTOR_ID });
    expect(await readAudit(onboardingId, 'customer_data.delivery_failed')).toHaveLength(0);
  });

  it('answers 502 and stays on the step when the endpoint answers 503', async () => {
    behaviour = 'unavailable';

    const onboardingId = await startAtSendStep();
    const response = await submit(onboardingId, {});

    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ code: 'CUSTOMER_DATA_DELIVERY_FAILED' });
    expect((await readOnboarding(onboardingId)).step).toBe('send');
    expect(await readDeliveries(onboardingId)).toEqual([]);
    expect(await readAudit(onboardingId, 'customer_data.delivered')).toHaveLength(0);

    const audit = await waitForAudit(onboardingId, 'customer_data.delivery_failed');

    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      stepName: 'send',
      connectorId: CONNECTOR_ID,
      reason: 'status',
      status: 503,
    });
  });

  it('answers 502 with reason timeout when the endpoint hangs past the timeout', async () => {
    behaviour = 'hang';

    const onboardingId = await startAtSendStep();
    const response = await submit(onboardingId, {});

    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ code: 'CUSTOMER_DATA_DELIVERY_FAILED' });
    expect((await readOnboarding(onboardingId)).step).toBe('send');
    expect(await readDeliveries(onboardingId)).toEqual([]);

    const audit = await waitForAudit(onboardingId, 'customer_data.delivery_failed');

    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ reason: 'timeout' });
  });

  it('delivers on a resubmit once the endpoint has recovered', async () => {
    behaviour = 'unavailable';

    const onboardingId = await startAtSendStep();

    await submit(onboardingId, {}).expect(502);

    behaviour = 'ok';
    await submitOk(onboardingId, {});

    expect((await readOnboarding(onboardingId)).status).toBe('approved');
    expect(capturedRequests).toHaveLength(2);
    expect(capturedRequests[1].headers['idempotency-key']).toBe(
      capturedRequests[0].headers['idempotency-key'],
    );
    expect(await readDeliveries(onboardingId)).toHaveLength(1);
    expect(await waitForAudit(onboardingId, 'customer_data.delivery_failed')).toHaveLength(1);
    expect(await readAudit(onboardingId, 'customer_data.delivered')).toHaveLength(1);
  });

  it('refuses to load a workflow whose sending step precedes create-customer', async () => {
    const response = await http()
      .post('/v1/admin/workflows/compile')
      .set('Cookie', operator.cookie)
      .send(
        sendWorkflow('send-before-customer-e2e', [
          { ...formStep, edges: { success: 'send' } },
          { ...sendStep, edges: { success: 'register' } },
          { ...createStep, edges: { success: 'approved' } },
          approvedStep,
        ]),
      )
      .expect(400);

    expect(response.body).toMatchObject({ code: 'WORKFLOW_INVALID', path: 'steps[1]' });
  });
});
