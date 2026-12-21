import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Webhook } from 'standardwebhooks';
import request from 'supertest';
import { DataSource, In, MoreThanOrEqual } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createDefaultOrganizationApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { AppMode } from '../src/config/app.config';
import { WebhookEventPayload, WebhookEventType } from '../src/webhook/webhook-event';

const ENVELOPE_MARKER = '__tsh_enc';
const SIGNING_SECRET_URL = '/v1/admin/organization/signing-secret';
const REVEAL_URL = `${SIGNING_SECRET_URL}/reveal`;
const ROTATE_URL = `${SIGNING_SECRET_URL}/rotate`;
const SIGNING_SECRET_ACTIONS = [
  'signing_secret.created',
  'signing_secret.revealed',
  'signing_secret.rotated',
];
const WORKFLOW_ID = 'signing-secrets-e2e';
const CONNECTOR_ID = 'http_customer_data';
const AUTHORIZATION = 'Bearer e2e-signing-secrets-token';
const CUSTOMER_PATH = '/customers';
const WEBHOOK_PATH = '/webhook';
const BASE_BACKOFF_MS = 1500;
const POLL_INTERVAL_MS = 25;
const WAIT_TIMEOUT_MS = 15000;

type Captured = {
  path: string;
  headers: IncomingMessage['headers'];
  rawBody: string;
};

type SecretRow = { organization_id: string; secret: Record<string, unknown> | null };

const sendWorkflow = {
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
    { name: 'register', type: 'create-customer', edges: { success: 'send' } },
    {
      name: 'send',
      type: 'send-customer-data',
      config: { connector: { fieldMapping: { name: 'fullName' } } },
      edges: { success: 'approved' },
    },
    { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
  ],
};

/**
 * Re-checks on a timer: what these conditions wait for — the outbox poller claiming a row and the
 * receiver answering — runs on this same event loop, which a tighter loop would starve.
 */
const waitForCondition = async (
  condition: () => boolean | Promise<boolean>,
  timeoutMs = WAIT_TIMEOUT_MS,
): Promise<void> => {
  const startedAt = Date.now();

  while (Date.now() - startedAt <= timeoutMs) {
    if (await condition()) {
      return;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new Error('Timed out waiting for test condition');
};

/** The three headers a receiver verifies with, as the plain strings the library takes. */
const verificationHeaders = (captured: Captured): Record<string, string> => ({
  'webhook-id': captured.headers['webhook-id'] as string,
  'webhook-timestamp': captured.headers['webhook-timestamp'] as string,
  'webhook-signature': captured.headers['webhook-signature'] as string,
});

const verifies = (captured: Captured, secret: string, rawBody = captured.rawBody): boolean => {
  try {
    new Webhook(secret).verify(rawBody, verificationHeaders(captured));

    return true;
  } catch {
    return false;
  }
};

const signatureCount = (captured: Captured): number =>
  (captured.headers['webhook-signature'] as string).split(' ').length;

/**
 * Story 4.11 end to end: the engine creates the organisation's signing secret, an admin reveals and
 * rotates it, and every outbox attempt and customer-data post verifies with the standard library.
 * Requires the integration stack (`pnpm stack:integration:up`).
 */
describe('signed outbound notifications (e2e)', () => {
  let app: NestExpressApplication | null = null;
  let receiver: Server | null = null;
  let receiverUrl = '';
  let workflowsDir = '';
  let admin: Operator;
  let manager: Operator;
  let superadmin: Operator;
  let consumerKey: ConsumerApiKey;
  let defaultOrganizationId = '';
  let bootOrganizationIds: string[] = [];
  let suiteStartedAt: Date;
  let initialSecret = '';
  let rotatedSecret = '';
  let webhookFailuresRemaining = 0;

  const captured: Captured[] = [];
  const createdOnboardingIds = new Set<string>();
  const createdOutboxIds = new Set<string>();
  const externalIds: string[] = [];

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const dataSource = (): DataSource => getApp().get(DataSource);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T[]> =>
    dataSource().query(sql, parameters) as Promise<T[]>;

  const startReceiver = async (): Promise<string> =>
    new Promise((resolve, reject) => {
      receiver = createServer((incoming: IncomingMessage, response: ServerResponse) => {
        void (async () => {
          const chunks: Buffer[] = [];

          for await (const chunk of incoming) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }

          const requestPath = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname;

          captured.push({
            path: requestPath,
            headers: incoming.headers,
            rawBody: Buffer.concat(chunks).toString('utf8'),
          });

          if (requestPath === WEBHOOK_PATH && webhookFailuresRemaining > 0) {
            webhookFailuresRemaining -= 1;
            response.statusCode = 500;
            response.end('receiver failed');
            return;
          }

          response.statusCode = requestPath === WEBHOOK_PATH ? 204 : 200;
          response.setHeader('Content-Type', 'application/json');
          response.end(requestPath === WEBHOOK_PATH ? undefined : '{}');
        })();
      });

      receiver.once('error', reject);
      receiver.listen(0, '127.0.0.1', () => {
        const address = receiver?.address();

        if (!address || typeof address === 'string') {
          reject(new Error('Unable to resolve receiver address'));
          return;
        }

        resolve(`http://127.0.0.1:${address.port}`);
      });
    });

  const openApp = async (mode: AppMode): Promise<void> => {
    process.env.MODE = mode;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    moduleFixture.get(ConfigService).set('MODE', mode);

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);
  };

  const closeApp = async (): Promise<void> => {
    if (app) {
      await app.close();
      app = null;
    }
  };

  const revealSecret = async (): Promise<string> => {
    const response = await http().post(REVEAL_URL).set('Cookie', admin.cookie).expect(200);

    return (response.body as { secret: string }).secret;
  };

  const auditRows = (actions: string[], actorIds?: string[]) =>
    dataSource()
      .getRepository(AuditLogEntity)
      .find({
        where: {
          action: In(actions),
          occurredAt: MoreThanOrEqual(suiteStartedAt),
          ...(actorIds && { actorId: In(actorIds) }),
        },
        order: { occurredAt: 'ASC', id: 'ASC' },
      });

  /** Inserts a due outbox row for a fresh onboarding in the default organization. */
  const enqueueOutboxRow = async (): Promise<{ eventId: string; outboxId: string }> => {
    const onboardingId = randomUUID();
    const outboxId = randomUUID();
    const eventId = randomUUID();
    const payload: WebhookEventPayload = {
      version: 1,
      event: {
        id: eventId,
        type: WebhookEventType.ONBOARDING_STATE_CHANGED,
        occurredAt: '2026-07-31T20:00:00.000Z',
      },
      onboarding: {
        id: onboardingId,
        workflowId: 'base',
        workflowVersion: 1,
        status: 'awaiting_user',
        currentStep: 'collect_email',
        completedAt: null,
      },
    };

    await query(
      `INSERT INTO onboardings (
         id, organization_id, workflow_version_id, status, current_step, context, expires_at,
         created_at, updated_at, completed_at
       ) VALUES ($1, $2, (
         SELECT wv.workflow_version_id FROM workflow_versions wv
         JOIN workflows w ON w.workflow_id = wv.workflow_id
         WHERE w.key = $3 AND wv.version = $4
       ), $5, $6, $7::jsonb, NULL, NOW(), NOW(), NULL)`,
      [onboardingId, defaultOrganizationId, 'base', 1, 'awaiting_user', 'collect_email', '{}'],
    );
    createdOnboardingIds.add(onboardingId);

    await query(
      `INSERT INTO client_webhook_outbox (
         id, onboarding_id, organization_id, event_id, event_type, endpoint_url, payload, status,
         attempts, max_attempts, base_delay_ms, backoff_multiplier, max_backoff_ms,
         next_delivery_at, created_at, updated_at
       ) VALUES ($1, $2, $3, ($6::jsonb->'event'->>'id')::uuid, $4, $5, $6::jsonb, 'PENDING', 0, 5, $7, 2, 300000,
         NOW() - INTERVAL '1 second', NOW(), NOW())`,
      [
        outboxId,
        onboardingId,
        defaultOrganizationId,
        WebhookEventType.ONBOARDING_STATE_CHANGED,
        `${receiverUrl}${WEBHOOK_PATH}`,
        JSON.stringify(payload),
        BASE_BACKOFF_MS,
      ],
    );
    createdOutboxIds.add(outboxId);

    return { eventId, outboxId };
  };

  const webhookRequests = (eventId: string): Captured[] =>
    captured.filter(
      (entry) => entry.path === WEBHOOK_PATH && entry.headers['webhook-id'] === eventId,
    );

  /** Enqueues one outbox row and waits for the worker in this process to post it. */
  const deliverOutboxRow = async (): Promise<Captured> => {
    const { eventId } = await enqueueOutboxRow();

    await waitForCondition(() => webhookRequests(eventId).length >= 1);

    return webhookRequests(eventId)[0];
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send(body);

  beforeAll(async () => {
    suiteStartedAt = new Date(Date.now() - 1);
    receiverUrl = await startReceiver();

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-signing-secrets-workflows-'));
    writeFileSync(
      path.join(workflowsDir, `${WORKFLOW_ID}.workflow.json`),
      JSON.stringify(sendWorkflow),
    );

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    // Empty, so onboardings made here enqueue nothing: the outbox rows are the ones this suite inserts.
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.CLIENT_WEBHOOK_TIMEOUT_MS = '1000';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;
    process.env.WEBHOOK_OUTBOX_QUEUE_NAME = `signing-secrets-e2e-${process.pid}-${Date.now()}`;
    process.env.WEBHOOK_OUTBOX_QUEUE_CONCURRENCY = '2';
    process.env.WEBHOOK_OUTBOX_WORKER_POLL_INTERVAL_MS = '100';
    process.env.WEBHOOK_OUTBOX_WORKER_BATCH_SIZE = '25';
    process.env.WEBHOOK_OUTBOX_WORKER_LEASE_MS = '6000';

    // The worker polls the whole outbox, and earlier suites leave due rows behind that would post
    // to whatever now listens on their ephemeral port. Park them past this run before the worker
    // role opens, rather than deleting rows a finished suite may still read.
    await openApp(AppMode.API_ONLY);
    await query(
      `UPDATE client_webhook_outbox
          SET next_delivery_at = NOW() + INTERVAL '1 day'
        WHERE status = 'PENDING' AND next_delivery_at <= NOW()`,
    );
    await closeApp();

    await openApp(AppMode.ALL);

    // The organizations that existed at boot, before any operator of this suite makes its own.
    bootOrganizationIds = (
      await query<{ id: string }>('SELECT id FROM auth."organization" ORDER BY "createdAt", id')
    ).map((row) => row.id);
    defaultOrganizationId = bootOrganizationIds[0];

    // A suite that stopped mid-rotation leaves a previous secret behind; this one starts from an
    // unrotated secret so the first reveal reports no open window.
    await query(
      `UPDATE organization_signing_secrets
          SET previous_secret = NULL, previous_expires_at = NULL
        WHERE organization_id = $1`,
      [defaultOrganizationId],
    );

    admin = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    manager = await createOperator(getApp(), { organizationRole: 'manager', twoFactor: true });
    superadmin = await createOperator(getApp(), { platformRole: 'superadmin', twoFactor: true });
    consumerKey = await createDefaultOrganizationApiKey(getApp());

    await query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .set('Cookie', superadmin.cookie)
      .send({
        settings: { url: `${receiverUrl}${CUSTOMER_PATH}`, authorizationHeader: AUTHORIZATION },
      })
      .expect(200);
  }, 90000);

  afterAll(async () => {
    if (app) {
      const outboxIds = Array.from(createdOutboxIds);
      const onboardingIds = Array.from(createdOnboardingIds);

      if (outboxIds.length > 0) {
        await query('DELETE FROM client_webhook_outbox WHERE id = ANY($1::uuid[])', [outboxIds]);
        await query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [outboxIds]);
      }

      if (onboardingIds.length > 0) {
        await query('DELETE FROM customer_data_deliveries WHERE onboarding_id = ANY($1::uuid[])', [
          onboardingIds,
        ]);
        await query('DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])', [
          onboardingIds,
        ]);
        await query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [onboardingIds]);
        await query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [onboardingIds]);
      }

      if (externalIds.length > 0) {
        await query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [externalIds]);
      }

      await query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
      await query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
      await deleteConsumerApiKeys(getApp());
      await deleteOperators(getApp());
      await closeApp();
    }

    if (receiver?.listening) {
      receiver.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        receiver?.close((error) => (error ? reject(error) : resolve()));
      });
    }

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('creates one encrypted secret per organization at boot and audits it as the engine', async () => {
    const rows = await query<SecretRow>(
      'SELECT organization_id, secret FROM organization_signing_secrets WHERE organization_id = ANY($1::text[])',
      [bootOrganizationIds],
    );

    expect(rows.map((row) => row.organization_id).sort()).toEqual([...bootOrganizationIds].sort());

    for (const row of rows) {
      expect(row.secret).toHaveProperty(ENVELOPE_MARKER);
      expect(JSON.stringify(row.secret)).not.toContain('whsec_');
    }

    const created = await dataSource()
      .getRepository(AuditLogEntity)
      .find({ where: { action: 'signing_secret.created', resourceId: In(bootOrganizationIds) } });

    expect(created.map((row) => row.resourceId).sort()).toEqual([...bootOrganizationIds].sort());

    for (const row of created) {
      expect(row).toMatchObject({
        actorType: 'system',
        actorId: 'engine',
        resourceType: 'organization_signing_secret',
      });
    }
  });

  it('lets an admin reveal the secret with no-store caching and audits the reveal once', async () => {
    const response = await http().post(REVEAL_URL).set('Cookie', admin.cookie).expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      secret: expect.stringMatching(/^whsec_\S+$/),
      previousExpiresAt: null,
    });
    initialSecret = (response.body as { secret: string }).secret;

    const revealed = await auditRows(['signing_secret.revealed'], [admin.userId]);

    expect(revealed).toHaveLength(1);
    expect(revealed[0]).toMatchObject({
      actorType: 'operator',
      actorId: admin.userId,
      resourceType: 'organization_signing_secret',
      resourceId: defaultOrganizationId,
    });
  });

  it('refuses a manager on read, reveal and rotate', async () => {
    const secretBefore = await revealSecret();

    await http().get(SIGNING_SECRET_URL).set('Cookie', manager.cookie).expect(403);
    await http().post(REVEAL_URL).set('Cookie', manager.cookie).expect(403);
    await http().post(ROTATE_URL).set('Cookie', manager.cookie).expect(403);

    expect(await auditRows(SIGNING_SECRET_ACTIONS, [manager.userId])).toHaveLength(0);
    expect(await revealSecret()).toBe(secretBefore);
  });

  it('signs an outbox delivery so it verifies with the secret, not with a changed body or another secret', async () => {
    const delivery = await deliverOutboxRow();

    expect(delivery.headers['webhook-timestamp']).toMatch(/^\d+$/);
    expect(signatureCount(delivery)).toBe(1);
    expect(verifies(delivery, initialSecret)).toBe(true);
    expect(verifies(delivery, initialSecret, `${delivery.rawBody} `)).toBe(false);
    expect(verifies(delivery, `whsec_${Buffer.from(randomUUID()).toString('base64')}`)).toBe(false);
  });

  it('re-signs a retry with the same webhook-id and a fresh timestamp', async () => {
    webhookFailuresRemaining = 1;

    const { eventId, outboxId } = await enqueueOutboxRow();

    await waitForCondition(() => webhookRequests(eventId).length >= 2, 30000);

    const [first, retry] = webhookRequests(eventId);
    const [row] = await query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM client_webhook_outbox WHERE id = $1',
      [outboxId],
    );

    expect(retry.headers['webhook-id']).toBe(first.headers['webhook-id']);
    expect(retry.headers['webhook-timestamp']).not.toBe(first.headers['webhook-timestamp']);
    expect(verifies(first, initialSecret)).toBe(true);
    expect(verifies(retry, initialSecret)).toBe(true);
    expect(row.attempts).toBeGreaterThanOrEqual(2);
  }, 40000);

  it('signs with both secrets during the rotation window and only the new one after it', async () => {
    const rotation = await http().post(ROTATE_URL).set('Cookie', admin.cookie).expect(200);

    expect(rotation.body).toEqual({
      createdAt: expect.any(String),
      rotatedAt: expect.any(String),
      previousExpiresAt: expect.any(String),
    });
    rotatedSecret = await revealSecret();
    expect(rotatedSecret).not.toBe(initialSecret);

    const duringWindow = await deliverOutboxRow();

    expect(signatureCount(duringWindow)).toBe(2);
    expect(verifies(duringWindow, rotatedSecret)).toBe(true);
    expect(verifies(duringWindow, initialSecret)).toBe(true);

    await query(
      `UPDATE organization_signing_secrets
          SET previous_expires_at = NOW() - INTERVAL '1 minute'
        WHERE organization_id = $1`,
      [defaultOrganizationId],
    );

    const afterWindow = await deliverOutboxRow();

    expect(signatureCount(afterWindow)).toBe(1);
    expect(verifies(afterWindow, rotatedSecret)).toBe(true);
    expect(verifies(afterWindow, initialSecret)).toBe(false);

    const rotated = await auditRows(['signing_secret.rotated'], [admin.userId]);

    expect(rotated).toHaveLength(1);
    expect(rotated[0]).toMatchObject({
      actorType: 'operator',
      resourceType: 'organization_signing_secret',
      resourceId: defaultOrganizationId,
    });
    expect(Object.keys(rotated[0].metadata).filter((key) => key !== 'previousExpiresAt')).toEqual(
      [],
    );
    expect(JSON.stringify(rotated[0])).not.toContain(initialSecret);
    expect(JSON.stringify(rotated[0])).not.toContain(rotatedSecret);
  }, 30000);

  it('signs a customer-data post with the idempotency key as webhook-id', async () => {
    const externalId = `e2e-signing-${randomUUID().slice(0, 8)}`;
    externalIds.push(externalId);

    const started = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({ workflowId: WORKFLOW_ID, customerExternalId: externalId })
      .expect(201);
    const onboardingId = (started.body as { onboardingId: string }).onboardingId;
    createdOnboardingIds.add(onboardingId);

    await submit(onboardingId, { fullName: 'Ada Lovelace' }).expect((response) =>
      expect([200, 201]).toContain(response.status),
    );
    await submit(onboardingId, {}).expect((response) =>
      expect([200, 201]).toContain(response.status),
    );
    await submit(onboardingId, {}).expect((response) =>
      expect([200, 201]).toContain(response.status),
    );

    const post = captured.find((entry) => entry.path === CUSTOMER_PATH);

    expect(post).toBeDefined();
    const bodyHash = createHash('sha256')
      .update(post?.rawBody ?? '')
      .digest('hex');
    expect(post?.headers['webhook-id']).toBe(`${onboardingId}:send:${bodyHash}`);
    expect(post?.headers['idempotency-key']).toBe(`${onboardingId}:send`);
    expect(post?.headers.authorization).toBe(AUTHORIZATION);
    expect(verifies(post as Captured, rotatedSecret)).toBe(true);
    expect(verifies(post as Captured, initialSecret)).toBe(false);
    expect(verifies(post as Captured, rotatedSecret, `${post?.rawBody} `)).toBe(false);
  });

  it('writes no secret value into any audit row', async () => {
    const rows = await dataSource()
      .getRepository(AuditLogEntity)
      .find({ where: { occurredAt: MoreThanOrEqual(suiteStartedAt) } });
    const adminRows = await auditRows(SIGNING_SECRET_ACTIONS, [admin.userId]);

    // Only this suite's own operator is counted: other suites and earlier boots leave rows of their own.
    expect(
      adminRows.filter((row) => row.action === 'signing_secret.revealed').length,
    ).toBeGreaterThan(0);
    expect(adminRows.filter((row) => row.action === 'signing_secret.rotated')).toHaveLength(1);

    for (const row of rows) {
      const stored = JSON.stringify({
        metadata: row.metadata,
        before: row.before,
        after: row.after,
      });

      expect(stored).not.toContain(initialSecret);
      expect(stored).not.toContain(rotatedSecret);
      expect(stored).not.toContain('whsec_');
    }
  });
});
