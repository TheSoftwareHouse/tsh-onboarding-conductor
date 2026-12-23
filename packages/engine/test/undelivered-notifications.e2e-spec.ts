import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Webhook } from 'standardwebhooks';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createConsumerApiKey,
  createDefaultOrganizationApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { AppMode } from '../src/config/app.config';
import { createWebhookEventPayload, WebhookEventType } from '../src/webhook/webhook-event';
import { WebhookService } from '../src/webhook/webhook.service';

const CONSUMER_URL = '/v1/notifications/undelivered';
const ADMIN_URL = '/v1/admin/notifications/undelivered';
const SIGNING_SECRET_REVEAL_URL = '/v1/admin/organization/signing-secret/reveal';
const SETTINGS_URL = '/v1/admin/organization/settings';
const RESEND_ACTION = 'webhook.outbound_resend_requested';
const UNSENT_ACTION = 'webhook.outbound_notification_unsent';
const INTENT_ACTION = 'webhook.outbound_intent_created';
const SETTINGS_CHANGED_ACTION = 'organization.settings_changed';
const OK_PATH = '/ok';
const FAIL_PATH = '/fail';
const MAX_ATTEMPTS = 5;
/** Far enough back that a resend's `last_attempted_at` is distinguishable from the seeded one. */
const SEEDED_ATTEMPT_AGE_MS = 60 * 60 * 1000;

type Captured = {
  path: string;
  headers: IncomingMessage['headers'];
  rawBody: string;
};

type Seeded = { outboxId: string; eventId: string };

type OutboxRow = {
  id: string;
  endpoint_url: string | null;
  status: string;
  attempts: number;
  last_attempted_at: Date | null;
  next_delivery_at: Date | null;
  delivered_at: Date | null;
};

type ListedNotification = {
  eventId: string;
  type: string;
  record: { type: string; id: string };
  lastAttemptedAt: string | null;
  attempts: number;
  reason: 'delivery_failed' | 'no_address';
};

const verifies = (captured: Captured, secret: string, rawBody = captured.rawBody): boolean => {
  try {
    new Webhook(secret).verify(rawBody, {
      'webhook-id': captured.headers['webhook-id'] as string,
      'webhook-timestamp': captured.headers['webhook-timestamp'] as string,
      'webhook-signature': captured.headers['webhook-signature'] as string,
    });

    return true;
  } catch {
    return false;
  }
};

/**
 * Story 4.17 end to end: notifications whose delivery was given up (outbox rows in `ERROR`) are
 * listed and resent with an organization API key and by an organization admin, one signed attempt
 * each, audited with who asked. Rows are seeded as the poller leaves them after five failed
 * attempts; a local HTTP server stands in for the integrator's endpoint. Requires the integration
 * stack (`pnpm stack:integration:up`).
 */
describe('undelivered notifications (e2e)', () => {
  let app: NestExpressApplication | null = null;
  let receiver: Server | null = null;
  let receiverUrl = '';
  let admin: Operator;
  let manager: Operator;
  let otherOrganizationOperator: Operator;
  let defaultOrganizationId: string;
  let defaultKey: ConsumerApiKey;
  let signingSecret: string;
  /** `ERROR` rows other suites left in the database, parked as `DELIVERED` for this run. */
  let parkedLeftoverIds: string[] = [];
  /** The settings table exactly as found: the suite's calls may create rows, and stray ones block other suites. */
  let savedSettingsRows: {
    organization_id: string;
    local_record: string;
    general_notification_url: string | null;
    updated_at: Date;
  }[];

  const captured: Captured[] = [];
  const createdOutboxIds = new Set<string>();

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const dataSource = (): DataSource => getApp().get(DataSource);
  const query = <T = unknown>(sql: string, parameters: unknown[] = []): Promise<T[]> =>
    dataSource().query(sql, parameters) as Promise<T[]>;

  const startReceiver = (): Promise<string> =>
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
          response.statusCode = requestPath === FAIL_PATH ? 500 : 204;
          response.end(requestPath === FAIL_PATH ? 'receiver failed' : undefined);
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

  /** An outbox row as the poller leaves it after its fifth failed attempt. */
  const seedUndelivered = async (
    endpointPath: string,
    organizationId: string = defaultOrganizationId,
  ): Promise<Seeded> => {
    const outboxId = randomUUID();
    const eventId = randomUUID();
    const payload = createWebhookEventPayload({
      eventId,
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      occurredAt: new Date(),
      onboarding: {
        id: randomUUID(),
        workflowId: 'base',
        workflowVersion: 1,
        status: 'awaiting_user',
        currentStep: 'collect_email',
        completedAt: null,
      },
    });

    await query(
      `INSERT INTO client_webhook_outbox (
         id, onboarding_id, organization_id, event_id, event_type, endpoint_url, payload, status,
         attempts, max_attempts, base_delay_ms, backoff_multiplier, max_backoff_ms,
         next_delivery_at, last_attempted_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'ERROR', $8, $8, 5000, 2, 300000,
                 NULL, $9, NOW(), NOW())`,
      [
        outboxId,
        payload.onboarding.id,
        organizationId,
        eventId,
        WebhookEventType.ONBOARDING_STATE_CHANGED,
        `${receiverUrl}${endpointPath}`,
        JSON.stringify(payload),
        MAX_ATTEMPTS,
        new Date(Date.now() - SEEDED_ATTEMPT_AGE_MS),
      ],
    );
    createdOutboxIds.add(outboxId);

    return { outboxId, eventId };
  };

  /** Emits `business.stakeholders_updated` the way a producer story will, and finds the row it wrote. */
  const emitBusinessEvent = async (): Promise<Seeded & { businessId: string }> => {
    const eventId = randomUUID();
    const businessId = randomUUID();

    await getApp()
      .get(WebhookService)
      .notifyOrganization(
        defaultOrganizationId,
        createWebhookEventPayload({
          eventId,
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          occurredAt: new Date(),
          business: { id: businessId },
        }),
      );

    const rows = await query<{ id: string }>(
      'SELECT id FROM client_webhook_outbox WHERE event_id = $1',
      [eventId],
    );

    expect(rows).toHaveLength(1);
    createdOutboxIds.add(rows[0].id);

    return { outboxId: rows[0].id, eventId, businessId };
  };

  const setAddress = (generalNotificationUrl: string | null) =>
    http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ generalNotificationUrl })
      .expect(200);

  const auditRowsFor = (action: string, outboxId: string) =>
    dataSource()
      .getRepository(AuditLogEntity)
      .find({ where: { action, resourceId: outboxId } });

  const readRow = async (outboxId: string): Promise<OutboxRow> => {
    const rows = await query<OutboxRow>('SELECT * FROM client_webhook_outbox WHERE id = $1', [
      outboxId,
    ]);

    expect(rows).toHaveLength(1);

    return rows[0];
  };

  const requestsFor = (eventId: string): Captured[] =>
    captured.filter((entry) => entry.headers['webhook-id'] === eventId);

  const withKey = (test: request.Test, key?: string): request.Test =>
    key === undefined ? test : test.set(CONSUMER_API_KEY_HEADER, key);

  const listWithKey = (key: ConsumerApiKey = defaultKey) =>
    withKey(http().get(CONSUMER_URL), key.key);

  const resendWithKey = (eventId: string, key: ConsumerApiKey = defaultKey) =>
    withKey(http().post(`${CONSUMER_URL}/${eventId}/resend`), key.key);

  const listAsAdmin = (operator: Operator = admin) =>
    http().get(ADMIN_URL).set('Cookie', operator.cookie);

  const resendAsAdmin = (eventId: string, operator: Operator = admin) =>
    http().post(`${ADMIN_URL}/${eventId}/resend`).set('Cookie', operator.cookie);

  const resendAllAsAdmin = (operator: Operator = admin) =>
    http().post(`${ADMIN_URL}/resend`).set('Cookie', operator.cookie);

  const eventIdsOf = (body: { items: ListedNotification[] }): string[] =>
    body.items.map((item) => item.eventId);

  const resendAuditRows = (outboxIds: string[]) =>
    dataSource()
      .getRepository(AuditLogEntity)
      .find({ where: { action: RESEND_ACTION, resourceId: In(outboxIds) } });

  const openApp = async (): Promise<void> => {
    process.env.MODE = AppMode.API_ONLY;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    moduleFixture.get(ConfigService).set('MODE', AppMode.API_ONLY);

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);
  };

  beforeAll(async () => {
    receiverUrl = await startReceiver();

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    // Empty, so nothing this suite does enqueues an outbox row of its own.
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.CLIENT_WEBHOOK_TIMEOUT_MS = '1000';
    process.env.WEBHOOK_OUTBOX_QUEUE_NAME = `undelivered-notifications-e2e-${process.pid}-${Date.now()}`;
    process.env.WEBHOOK_OUTBOX_QUEUE_CONCURRENCY = '2';

    await openApp();

    // The list and "resend all" read every `ERROR` row of the default organization, and earlier
    // suites leave theirs behind. Park them as delivered for this run and put them back at the end,
    // rather than deleting rows a finished suite may still be read for.
    parkedLeftoverIds = (
      await query<{ id: string }>(
        `UPDATE client_webhook_outbox SET status = 'DELIVERED', delivered_at = NOW()
          WHERE status = 'ERROR' RETURNING id`,
      )
    ).map((row) => row.id);

    defaultOrganizationId = (
      await query<{ id: string }>('SELECT id FROM auth."organization" ORDER BY "createdAt", id')
    )[0].id;
    savedSettingsRows = await query(
      'SELECT organization_id, local_record, general_notification_url, updated_at FROM organization_settings',
    );

    admin = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    manager = await createOperator(getApp(), { organizationRole: 'manager', twoFactor: true });
    otherOrganizationOperator = await createOperator(getApp(), {
      organizationRole: 'admin',
      twoFactor: true,
    });
    defaultKey = await createDefaultOrganizationApiKey(getApp());

    const reveal = await http()
      .post(SIGNING_SECRET_REVEAL_URL)
      .set('Cookie', admin.cookie)
      .expect(200);
    signingSecret = (reveal.body as { secret: string }).secret;
  }, 90000);

  afterEach(async () => {
    captured.length = 0;

    if (!app) {
      return;
    }

    const outboxIds = Array.from(createdOutboxIds);

    if (outboxIds.length > 0) {
      await query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [outboxIds]);
      await query('DELETE FROM client_webhook_outbox WHERE id = ANY($1::uuid[])', [outboxIds]);
    }

    createdOutboxIds.clear();
    // Every test starts with no address set; the original one comes back in `afterAll`.
    await query(
      'UPDATE organization_settings SET general_notification_url = NULL WHERE organization_id = $1',
      [defaultOrganizationId],
    );
  });

  afterAll(async () => {
    if (app) {
      if (parkedLeftoverIds.length > 0) {
        await query(
          `UPDATE client_webhook_outbox SET status = 'ERROR', delivered_at = NULL
            WHERE id = ANY($1::uuid[])`,
          [parkedLeftoverIds],
        );
      }

      await query('DELETE FROM audit_log WHERE action = $1 AND actor_id = $2', [
        SETTINGS_CHANGED_ACTION,
        admin.userId,
      ]);

      await query('DELETE FROM organization_settings');

      for (const row of savedSettingsRows) {
        await query(
          `INSERT INTO organization_settings
             (organization_id, local_record, general_notification_url, updated_at)
           VALUES ($1, $2, $3, $4)`,
          [row.organization_id, row.local_record, row.general_notification_url, row.updated_at],
        );
      }

      await deleteConsumerApiKeys(getApp());
      await deleteOperators(getApp());
      await app.close();
      app = null;
    }

    if (receiver?.listening) {
      receiver.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        receiver?.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('lists an undelivered notification with its event id, type, record and last attempt (AC1)', async () => {
    const { outboxId, eventId } = await seedUndelivered(OK_PATH);
    const row = await readRow(outboxId);

    const response = await listWithKey().expect(200);

    expect(response.body.items).toEqual([
      {
        eventId,
        type: WebhookEventType.ONBOARDING_STATE_CHANGED,
        record: { type: 'onboarding', id: expect.any(String) },
        lastAttemptedAt: (row.last_attempted_at as Date).toISOString(),
        attempts: MAX_ATTEMPTS,
        reason: 'delivery_failed',
      },
    ]);
    // Never the payload or the target URL.
    expect(JSON.stringify(response.body)).not.toContain(receiverUrl);
    expect(JSON.stringify(response.body)).not.toContain('"payload"');
  });

  it('resends once with the same event id and a valid signature, and takes it off the list (AC2, AC3)', async () => {
    const { outboxId, eventId } = await seedUndelivered(OK_PATH);

    const response = await resendWithKey(eventId).expect(200);

    expect(response.body).toMatchObject({ eventId, delivered: true });
    expect(requestsFor(eventId)).toHaveLength(1);

    const [delivery] = requestsFor(eventId);

    expect(delivery.headers['webhook-id']).toBe(eventId);
    expect(delivery.headers['x-webhook-event-id']).toBe(eventId);
    expect(verifies(delivery, signingSecret)).toBe(true);
    expect(verifies(delivery, signingSecret, `${delivery.rawBody} `)).toBe(false);

    const row = await readRow(outboxId);

    expect(row.status).toBe('DELIVERED');
    expect(row.attempts).toBe(MAX_ATTEMPTS + 1);
    expect(eventIdsOf((await listWithKey().expect(200)).body)).not.toContain(eventId);
    // Delivered, so no longer addressable either.
    await resendWithKey(eventId).expect(404);
    expect(requestsFor(eventId)).toHaveLength(1);
  });

  it('answers a failed resend with delivered false, keeps the notification listed and schedules no retry (AC4)', async () => {
    const { outboxId, eventId } = await seedUndelivered(FAIL_PATH);
    const before = await readRow(outboxId);

    const response = await resendWithKey(eventId).expect(200);

    expect(response.body).toMatchObject({ eventId, delivered: false });
    expect(requestsFor(eventId)).toHaveLength(1);

    const after = await readRow(outboxId);

    expect(after.status).toBe('ERROR');
    expect(after.attempts).toBe(before.attempts + 1);
    expect(after.next_delivery_at).toBeNull();
    expect((after.last_attempted_at as Date).getTime()).toBeGreaterThan(
      (before.last_attempted_at as Date).getTime(),
    );

    const listed = (await listWithKey().expect(200)).body as { items: ListedNotification[] };

    expect(listed.items.find((item) => item.eventId === eventId)).toMatchObject({
      attempts: MAX_ATTEMPTS + 1,
      lastAttemptedAt: (after.last_attempted_at as Date).toISOString(),
    });
  });

  it('gives an admin the same list and resends one notification from the panel routes (AC7)', async () => {
    const first = await seedUndelivered(OK_PATH);
    const second = await seedUndelivered(OK_PATH);

    const apiList = (await listWithKey().expect(200)).body;
    const adminList = (await listAsAdmin().expect(200)).body;

    expect(adminList.items).toEqual(apiList.items);
    expect(eventIdsOf(adminList).sort()).toEqual([first.eventId, second.eventId].sort());

    const response = await resendAsAdmin(first.eventId).expect(200);

    expect(response.body).toMatchObject({ eventId: first.eventId, delivered: true });
    expect(verifies(requestsFor(first.eventId)[0], signingSecret)).toBe(true);
    expect(eventIdsOf((await listAsAdmin().expect(200)).body)).toEqual([second.eventId]);
  });

  it('resends all with one delivered and one failing, and lists the one still undelivered (AC7, AC8)', async () => {
    const ok = await seedUndelivered(OK_PATH);
    const failing = await seedUndelivered(FAIL_PATH);

    const response = await resendAllAsAdmin().expect(200);

    expect(response.body).toEqual({
      attempted: 2,
      delivered: 1,
      stillUndelivered: [
        expect.objectContaining({ eventId: failing.eventId, attempts: MAX_ATTEMPTS + 1 }),
      ],
    });
    expect(requestsFor(ok.eventId)).toHaveLength(1);
    expect(requestsFor(failing.eventId)).toHaveLength(1);
    expect(eventIdsOf((await listAsAdmin().expect(200)).body)).toEqual([failing.eventId]);
  });

  it("answers another organization's notification as an unknown one, for list and resend (AC9)", async () => {
    const foreign = await seedUndelivered(
      OK_PATH,
      otherOrganizationOperator.organizationId as string,
    );
    const unknown = await resendWithKey(randomUUID()).expect(404);

    expect(eventIdsOf((await listWithKey().expect(200)).body)).not.toContain(foreign.eventId);
    expect(eventIdsOf((await listAsAdmin().expect(200)).body)).not.toContain(foreign.eventId);

    const refused = await resendWithKey(foreign.eventId).expect(404);

    expect(refused.body.code).toBe('UNDELIVERED_NOTIFICATION_NOT_FOUND');
    expect(refused.body).toEqual(unknown.body);
    expect(requestsFor(foreign.eventId)).toHaveLength(0);
    expect((await readRow(foreign.outboxId)).status).toBe('ERROR');
  });

  it('refuses a missing, an unknown and a revoked key with 401 (AC9)', async () => {
    const { eventId } = await seedUndelivered(OK_PATH);
    const revoked = await createConsumerApiKey(getApp(), otherOrganizationOperator);

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', otherOrganizationOperator.cookie)
      .send({ keyId: revoked.id, configId: 'organization' })
      .expect(200);

    for (const key of [undefined, 'osk_unknown', revoked.key]) {
      for (const call of [
        withKey(http().get(CONSUMER_URL), key),
        withKey(http().post(`${CONSUMER_URL}/${eventId}/resend`), key),
      ]) {
        const response = await call;

        expect(response.status).toBe(401);
        expect(response.body.code).toBe('API_KEY_REQUIRED');
      }
    }

    expect(requestsFor(eventId)).toHaveLength(0);
  });

  it('refuses a manager on all three admin routes with 403, and sends nothing (AC9)', async () => {
    const { outboxId, eventId } = await seedUndelivered(OK_PATH);

    await listAsAdmin(manager).expect(403);
    await resendAsAdmin(eventId, manager).expect(403);
    await resendAllAsAdmin(manager).expect(403);

    expect(captured).toHaveLength(0);
    expect((await readRow(outboxId)).status).toBe('ERROR');
  });

  it('audits every resend with who asked, bulk ones as bulk, and never a payload or a signature (AC10)', async () => {
    const byKey = await seedUndelivered(OK_PATH);
    const byAdmin = await seedUndelivered(FAIL_PATH);
    const bulkOk = await seedUndelivered(OK_PATH);

    await resendWithKey(byKey.eventId).expect(200);
    await resendAsAdmin(byAdmin.eventId).expect(200);
    // `byAdmin` is still undelivered, so "resend all" takes it again together with `bulkOk`.
    await resendAllAsAdmin().expect(200);

    const rows = await resendAuditRows([byKey.outboxId, byAdmin.outboxId, bulkOk.outboxId]);
    const rowsFor = (outboxId: string) => rows.filter((row) => row.resourceId === outboxId);

    expect(rows).toHaveLength(4);

    const [keyRow] = rowsFor(byKey.outboxId);

    expect(keyRow).toMatchObject({
      actorType: 'api_key',
      actorId: defaultKey.id,
      resourceType: 'client_webhook_outbox',
      metadata: {
        eventId: byKey.eventId,
        eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
        delivered: true,
        apiKeyName: defaultKey.name,
      },
    });
    expect(keyRow.metadata).not.toHaveProperty('bulk');

    const adminRows = rowsFor(byAdmin.outboxId);

    expect(adminRows).toHaveLength(2);
    adminRows.forEach((row) =>
      expect(row).toMatchObject({ actorType: 'operator', actorId: admin.userId }),
    );
    expect(adminRows.filter((row) => row.metadata.bulk === true)).toHaveLength(1);
    expect(adminRows.filter((row) => !('bulk' in row.metadata))).toHaveLength(1);
    adminRows.forEach((row) => expect(row.metadata.delivered).toBe(false));

    const [bulkRow] = rowsFor(bulkOk.outboxId);

    expect(bulkRow).toMatchObject({
      actorType: 'operator',
      actorId: admin.userId,
      metadata: { eventId: bulkOk.eventId, delivered: true, bulk: true },
    });

    const serialized = JSON.stringify(rows);

    expect(serialized).not.toContain(defaultKey.key);
    expect(serialized).not.toContain(signingSecret);
    expect(serialized).not.toContain('webhook-signature');
    expect(serialized).not.toContain('v1,');
    rows.forEach((row) => {
      expect(Object.keys(row.metadata).sort()).toEqual(
        expect.arrayContaining(['delivered', 'eventId', 'eventType', 'onboardingId']),
      );
      expect(row.metadata).not.toHaveProperty('payload');
    });
  });

  describe('no general notification address (AC5, AC6)', () => {
    it('keeps the event as an unsent row and audits it', async () => {
      const { outboxId, eventId, businessId } = await emitBusinessEvent();
      const row = await readRow(outboxId);

      expect(row).toMatchObject({
        status: 'ERROR',
        endpoint_url: null,
        attempts: 0,
        last_attempted_at: null,
      });

      const [audit, ...rest] = await auditRowsFor(UNSENT_ACTION, outboxId);

      expect(rest).toHaveLength(0);
      expect(audit).toMatchObject({
        resourceType: 'client_webhook_outbox',
        metadata: {
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          reason: 'no_general_notification_address',
          businessId,
        },
      });
      expect(requestsFor(eventId)).toHaveLength(0);
    });

    it('lists it on both routes with reason no_address, no last attempt and a business record (AC5)', async () => {
      const { eventId, businessId } = await emitBusinessEvent();
      const expected = {
        eventId,
        type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        record: { type: 'business', id: businessId },
        lastAttemptedAt: null,
        attempts: 0,
        reason: 'no_address',
      };

      expect((await listWithKey().expect(200)).body.items).toEqual([expected]);
      expect((await listAsAdmin().expect(200)).body.items).toEqual([expected]);
    });

    it('lists unsent rows after the failed ones', async () => {
      const unsent = await emitBusinessEvent();
      const failed = await seedUndelivered(OK_PATH);

      expect(eventIdsOf((await listWithKey().expect(200)).body)).toEqual([
        failed.eventId,
        unsent.eventId,
      ]);
    });

    it('refuses a resend with 409 on both routes, sends nothing and changes nothing (AC6)', async () => {
      const { outboxId, eventId } = await emitBusinessEvent();
      const before = await readRow(outboxId);

      for (const call of [resendWithKey(eventId), resendAsAdmin(eventId)]) {
        const response = await call;

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('NOTIFICATION_ADDRESS_NOT_SET');
      }

      expect(captured).toHaveLength(0);
      expect(await readRow(outboxId)).toEqual(before);
      expect(await resendAuditRows([outboxId])).toHaveLength(0);
      expect(eventIdsOf((await listWithKey().expect(200)).body)).toContain(eventId);
    });

    it('leaves it out of "resend all" while still resending the others', async () => {
      const unsent = await emitBusinessEvent();
      const ok = await seedUndelivered(OK_PATH);
      const beforeUnsent = await readRow(unsent.outboxId);

      const response = await resendAllAsAdmin().expect(200);

      expect(response.body.attempted).toBe(1);
      expect(response.body.delivered).toBe(1);
      expect(requestsFor(ok.eventId)).toHaveLength(1);
      expect(requestsFor(unsent.eventId)).toHaveLength(0);
      expect(await readRow(unsent.outboxId)).toEqual(beforeUnsent);
      expect(eventIdsOf((await listAsAdmin().expect(200)).body)).toEqual([unsent.eventId]);
    });

    it('delivers it once, signed, to the address current at resend time, and takes it off the list', async () => {
      const { outboxId, eventId, businessId } = await emitBusinessEvent();

      await resendWithKey(eventId).expect(409);
      await setAddress(`${receiverUrl}${OK_PATH}`);

      const response = await resendWithKey(eventId).expect(200);

      expect(response.body).toMatchObject({ eventId, delivered: true });
      expect(requestsFor(eventId)).toHaveLength(1);

      const [delivery] = requestsFor(eventId);

      expect(delivery.path).toBe(OK_PATH);
      expect(delivery.headers['webhook-id']).toBe(eventId);
      expect(verifies(delivery, signingSecret)).toBe(true);
      expect(JSON.parse(delivery.rawBody)).toMatchObject({
        event: { id: eventId, type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED },
        business: { id: businessId },
      });

      const row = await readRow(outboxId);

      expect(row).toMatchObject({
        status: 'DELIVERED',
        attempts: 1,
        endpoint_url: `${receiverUrl}${OK_PATH}`,
      });
      expect(eventIdsOf((await listWithKey().expect(200)).body)).not.toContain(eventId);

      const [audit, ...rest] = await resendAuditRows([outboxId]);

      expect(rest).toHaveLength(0);
      expect(audit.metadata).toMatchObject({ eventId, businessId, delivered: true });
      expect(audit.metadata).not.toHaveProperty('onboardingId');
    });

    it('includes it in "resend all" once an address is set', async () => {
      const { outboxId, eventId } = await emitBusinessEvent();

      await setAddress(`${receiverUrl}${OK_PATH}`);

      const response = await resendAllAsAdmin().expect(200);

      expect(response.body).toMatchObject({ attempted: 1, delivered: 1, stillUndelivered: [] });
      expect(requestsFor(eventId)).toHaveLength(1);
      expect((await readRow(outboxId)).status).toBe('DELIVERED');
    });

    it('writes a PENDING row to the address, with an intent audit, when one is set', async () => {
      await setAddress(`${receiverUrl}${OK_PATH}`);

      const { outboxId, eventId } = await emitBusinessEvent();
      const row = await readRow(outboxId);

      expect(row).toMatchObject({
        status: 'PENDING',
        endpoint_url: `${receiverUrl}${OK_PATH}`,
        attempts: 0,
      });
      expect(await auditRowsFor(UNSENT_ACTION, outboxId)).toHaveLength(0);
      expect(await auditRowsFor(INTENT_ACTION, outboxId)).toHaveLength(1);
      // A pending row is not undelivered; this app runs no worker, so nothing is sent either.
      expect(eventIdsOf((await listWithKey().expect(200)).body)).not.toContain(eventId);
      expect(requestsFor(eventId)).toHaveLength(0);
    });
  });
});
