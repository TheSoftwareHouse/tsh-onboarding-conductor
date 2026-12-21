import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer,
  IncomingHttpHeaders,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Webhook } from 'standardwebhooks';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { startE2eServer } from './e2e-server';
import { SigningSecretsService } from '../src/signing-secrets/signing-secrets.service';

const WORKFLOW_ID = 'customer-created-notification-e2e';

type CapturedRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  body: unknown;
};

type OnboardingRow = { customer_id: string | null; status: string; organization_id: string };

describe('customer-created notification (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let consumerServer: Server | undefined;
  let workflowsDir: string;

  const capturedRequests: CapturedRequest[] = [];
  const createdOnboardingIds = new Set<string>();
  // The volume is shared, so each run tags its external ids and removes exactly what it made.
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
            rawBody,
            body: rawBody.length > 0 ? JSON.parse(rawBody) : undefined,
          });

          response.statusCode = 200;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ status: 'OK' }));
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

  const writeWorkflow = (directory: string) => {
    writeFileSync(
      path.join(directory, `${WORKFLOW_ID}.workflow.json`),
      JSON.stringify({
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
          { name: 'register', type: 'create-customer', edges: { success: 'announce_customer' } },
          {
            name: 'announce_customer',
            type: 'http-call',
            config: {
              connector: { name: 'customer_created_notification' },
              request: {
                method: 'POST',
                url: '{{secrets.e2eConsumer.baseUrl}}/customers',
                sign: true,
                body: {
                  customerId: '{{execution.customerId}}',
                  onboardingId: '{{execution.onboardingId}}',
                  customerExternalId: '{{execution.customerExternalId}}',
                },
              },
            },
            edges: { success: 'approved' },
          },
          { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
        ],
      }),
    );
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

  const startOnboarding = async (externalId?: string): Promise<string> => {
    const response = await http()
      .post('/v1/onboardings')
      .send({ workflowId: WORKFLOW_ID, ...(externalId ? { customerExternalId: externalId } : {}) })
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

  const readOnboarding = async (onboardingId: string): Promise<OnboardingRow> => {
    const [row] = await query<OnboardingRow>(
      'SELECT customer_id, status, organization_id FROM onboardings WHERE id = $1',
      [onboardingId],
    );

    return row;
  };

  beforeAll(async () => {
    const consumerBaseUrl = await startConsumerServer();

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-customer-created-workflows-'));
    writeWorkflow(workflowsDir);

    // This suite sends no admin session; admin auth has its own e2e spec.
    process.env.ADMIN_AUTH_ENABLED = 'false';
    // Sibling suites in this process point this at a live server of their own, so it is reset
    // rather than inherited; everything else comes from .env.
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;
    process.env.HTTP_CONNECTOR_SECRETS = JSON.stringify({
      e2eConsumer: { baseUrl: consumerBaseUrl },
    });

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

      // A customer started without an external id has none to find it by, so the run's customers
      // are read from its onboardings before those go.
      let customerIds: string[] = [];

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);
        const rows: { customer_id: string }[] = await dataSource.query(
          'SELECT customer_id FROM onboardings WHERE id = ANY($1::uuid[]) AND customer_id IS NOT NULL',
          [ids],
        );

        customerIds = rows.map((row) => row.customer_id);

        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      // Onboardings go first: they hold the foreign key to the customers.
      if (customerIds.length > 0 || externalIds.length > 0) {
        await dataSource.query(
          'DELETE FROM customers WHERE id = ANY($1::uuid[]) OR external_id = ANY($2::text[])',
          [customerIds, externalIds],
        );
      }

      // Startup published this throwaway workflow into the shared workflows table; leaving it
      // there would break every later boot that lacks its consumer secret.
      await dataSource.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
    }

    await app?.close();

    if (consumerServer?.listening) {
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
  });

  it('sends the customer id, the onboarding id and the external id from the http-call step', async () => {
    const externalId = `e2e-${runTag}-with`;

    externalIds.push(externalId);

    const onboardingId = await startOnboarding(externalId);

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});
    await submitOk(onboardingId, {});

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.status).toBe('approved');
    expect(onboarding.customer_id).not.toBeNull();
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]).toMatchObject({ method: 'POST', path: '/customers' });
    expect(capturedRequests[0].body).toEqual({
      customerId: onboarding.customer_id,
      onboardingId,
      customerExternalId: externalId,
    });
  });

  it('signs the notification with the organisation secret when the step sets sign', async () => {
    const onboardingId = await startOnboarding();

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});
    await submitOk(onboardingId, {});

    const onboarding = await readOnboarding(onboardingId);
    const { secret } = await getApp()
      .get(SigningSecretsService)
      .getOrCreateCurrent(onboarding.organization_id);
    const [notification] = capturedRequests;
    const headers = {
      'webhook-id': notification.headers['webhook-id'] as string,
      'webhook-timestamp': notification.headers['webhook-timestamp'] as string,
      'webhook-signature': notification.headers['webhook-signature'] as string,
    };

    expect(capturedRequests).toHaveLength(1);
    const bodyHash = createHash('sha256').update(notification.rawBody).digest('hex');
    expect(headers['webhook-id']).toBe(`${onboardingId}:announce_customer:${bodyHash}`);
    expect(() => new Webhook(secret).verify(notification.rawBody, headers)).not.toThrow();
    expect(() => new Webhook(secret).verify(`${notification.rawBody} `, headers)).toThrow();
  });

  it('sends null as the external id when none was passed at start', async () => {
    const onboardingId = await startOnboarding();

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});
    await submitOk(onboardingId, {});

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.status).toBe('approved');
    expect(onboarding.customer_id).not.toBeNull();
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0].body).toEqual({
      customerId: onboarding.customer_id,
      onboardingId,
      customerExternalId: null,
    });
  });

  it('sends nothing before the http-call step is submitted', async () => {
    const externalId = `e2e-${runTag}-before`;

    externalIds.push(externalId);

    const onboardingId = await startOnboarding(externalId);

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});

    expect((await readOnboarding(onboardingId)).customer_id).not.toBeNull();
    expect(capturedRequests).toHaveLength(0);
  });
});
