import 'reflect-metadata';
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
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { MockAsyncCallbackConnector } from '../src/connectors/adapters/fixtures/mock-async-callback.connector';
import { CustomerEntity } from '../src/customers/entity/customer.entity';
import { OnboardingEntity } from '../src/onboardings/entity/onboarding.entity';
import { exceptionFactory } from '../src/validation/validation-exception.factory';
import { ensureAgreementPublished } from './agreements.support';
import { startE2eServer } from './e2e-server';

const ESSENTIALS_WORKFLOW_ID = 'customer-essentials';
const FOLLOWUP_WORKFLOW_ID = 'customer-essentials-followup';
const MANUAL_REVIEW_WORKFLOW_ID = 'customer-essentials-manual-review';
const AGREEMENT_KEY = 'customer-essentials-terms';
const PROVIDER_ID = 'mock_async_callback';
const CONNECTOR_ID = 'http_customer_data';
const WEBHOOK_ROUTE_PREFIX = '/v1/webhooks/';
const DAY_MS = 24 * 60 * 60 * 1000;
const ENVELOPE_MARKER = '__tsh_enc';

type CallbackExpiry = { expiresAt: string } | { termless: true };
type CallbackStatus = 'accepted' | 'rejected';
type Parked = { onboardingId: string; customerId: string; providerReference: string };
type AuditRow = { metadata: Record<string, unknown> };
type StoredExpiry = { document_expiry: Record<string, unknown> | null };

const isoDay = (daysFromNow: number): string =>
  new Date(Date.now() + daysFromNow * DAY_MS).toISOString().slice(0, 10);

/**
 * The steps a client submits to reach the parked verification step: the name, the customer, then
 * (in `customer-essentials` only) the terms, then the verification that parks.
 */
const ESSENTIALS_SUBMISSIONS = [{ fullName: 'Ada Lovelace' }, {}, { termsAccepted: true }, {}];
const MANUAL_REVIEW_SUBMISSIONS = [{ fullName: 'Ada Lovelace' }, {}, {}];

/**
 * A verification that an operator finishes, so the expiry reaches the customer through
 * `manualReview` rather than `submit`. Written into this suite's own `WORKFLOWS_USERS_DIR`.
 */
const MANUAL_REVIEW_WORKFLOW = {
  id: MANUAL_REVIEW_WORKFLOW_ID,
  version: 1,
  name: 'Customer essentials finished by a manual review',
  initial: 'collect_name',
  steps: [
    {
      name: 'collect_name',
      type: 'form',
      config: { fields: { fullName: { type: 'text', required: true, persist: true } } },
      edges: { success: 'register' },
    },
    { name: 'register', type: 'create-customer', edges: { success: 'await_verification' } },
    {
      name: 'await_verification',
      type: 'connector-call',
      config: {
        connectors: [
          {
            name: 'mock_async_callback',
            id: 'mock_async_callback',
            type: 'custom',
            order: 1,
            async: true,
            fieldMapping: {},
          },
        ],
      },
      edges: { success: 'review' },
    },
    { name: 'review', type: 'manual-review', edges: { approve: 'approved', reject: 'rejected' } },
    { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
    { name: 'rejected', type: 'terminal', config: { outcome: 'rejected' } },
  ],
};

describe('customer essentials kept after a drop (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let consumerServer: Server | undefined;
  let workflowsDir: string;
  let provider: MockAsyncCallbackConnector;

  const createdOnboardingIds = new Set<string>();
  const createdCustomerIds = new Set<string>();
  // The Compose volume is shared and outlives a run, so every run tags what it creates.
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const startConsumerServer = async (): Promise<string> =>
    new Promise((resolve, reject) => {
      consumerServer = createServer((incoming: IncomingMessage, response: ServerResponse) => {
        incoming.resume();
        incoming.on('end', () => {
          response.statusCode = 200;
          response.setHeader('Content-Type', 'application/json');
          response.end('{}');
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

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  const submitOk = async (onboardingId: string, body: Record<string, unknown>) => {
    const response = await submit(onboardingId, body);

    expect([200, 201]).toContain(response.status);
  };

  // Through the entity, not raw SQL: `context` is stored as an envelope.
  const readOnboarding = async (onboardingId: string) => {
    const row = await getApp()
      .get(DataSource)
      .getRepository(OnboardingEntity)
      .findOneByOrFail({ id: onboardingId });

    return {
      status: row.status,
      step: row.currentStep,
      context: row.context,
      dropped_at: row.localRecordDroppedAt,
    };
  };

  // Through the entity, not raw SQL: `metadata` is stored as an envelope.
  const readCustomerAudit = (customerId: string): Promise<AuditRow[]> =>
    getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({
        where: { resourceId: customerId, action: 'customer.document_expiry_recorded' },
        order: { occurredAt: 'ASC', id: 'ASC' },
      }) as Promise<AuditRow[]>;

  /**
   * Both stored expiries exactly as they sit in the database, bypassing the transformer, so a write
   * that skipped encryption shows up as plain JSON.
   */
  const readStoredExpiries = async (onboardingId: string, customerId: string) => {
    const [onboarding] = await query<StoredExpiry>(
      'SELECT document_expiry FROM onboardings WHERE id = $1',
      [onboardingId],
    );
    const [customer] = await query<StoredExpiry>(
      'SELECT document_expiry FROM customers WHERE id = $1',
      [customerId],
    );

    return { onboarding: onboarding.document_expiry, customer: customer.document_expiry };
  };

  const expectSealed = (stored: Record<string, unknown> | null, expiryDay: string) => {
    expect(stored).not.toBeNull();
    expect(ENVELOPE_MARKER in stored!).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(expiryDay);
  };

  const getCustomer = async (customerId: string) =>
    (await http().get(`/v1/admin/customers/${customerId}`).expect(200)).body as {
      documentExpiry: { expiresAt: string | null; termless: boolean } | null;
    };

  /** Brings an onboarding of `workflowId` to its parked verification step. */
  const startParked = async (
    workflowId = ESSENTIALS_WORKFLOW_ID,
    submissions: readonly Record<string, unknown>[] = ESSENTIALS_SUBMISSIONS,
  ): Promise<Parked> => {
    const externalId = `e2e-${runTag}-${externalIds.length}`;

    externalIds.push(externalId);

    const started = await http()
      .post('/v1/onboardings')
      .send({ workflowId, customerExternalId: externalId })
      .expect(201);
    const onboardingId = started.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    for (const body of submissions) {
      await submitOk(onboardingId, body);
    }

    const initiation = provider.getLatestInitiation();

    expect(initiation).toMatchObject({ onboardingId });

    const [customer] = await query<{ id: string }>(
      'SELECT id FROM customers WHERE external_id = $1',
      [externalId],
    );

    createdCustomerIds.add(customer.id);

    return {
      onboardingId,
      customerId: customer.id,
      providerReference: initiation!.providerReference,
    };
  };

  const postCallback = (parked: Parked, status: CallbackStatus, documentExpiry?: CallbackExpiry) =>
    http()
      .post(`${WEBHOOK_ROUTE_PREFIX}${PROVIDER_ID}/callback`)
      .set('content-type', 'application/json')
      .send(
        Buffer.from(
          provider.emitProviderCallback({
            providerReference: parked.providerReference,
            submittedData: {},
            status,
            documentExpiry,
          }).rawBody,
        ).toString('utf8'),
      );

  /** Parks, delivers an approving callback and runs the sending step to the finish. */
  const finishWith = async (documentExpiry?: CallbackExpiry): Promise<Parked> => {
    const parked = await startParked();

    await postCallback(parked, 'accepted', documentExpiry).expect(204);
    await submitOk(parked.onboardingId, {});

    return parked;
  };

  const followUp = async (customerId: string): Promise<string> => {
    const started = await http()
      .post('/v1/onboardings')
      .send({ workflowId: FOLLOWUP_WORKFLOW_ID, customerId })
      .expect(201);
    const onboardingId = started.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);
    await submitOk(onboardingId, {});

    return (await readOnboarding(onboardingId)).step;
  };

  beforeAll(async () => {
    const consumerUrl = await startConsumerServer();

    // Sibling suites in this process leave their own throwaway directory here, so it is reset.
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-customer-essentials-workflows-'));
    writeFileSync(
      path.join(workflowsDir, `${MANUAL_REVIEW_WORKFLOW_ID}.workflow.json`),
      JSON.stringify(MANUAL_REVIEW_WORKFLOW, null, 2),
    );

    process.env.ADMIN_AUTH_ENABLED = 'false';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>(undefined, {
      bodyParser: false,
    });
    const isCallback = (req: { originalUrl?: string; url?: string }): boolean =>
      (req.originalUrl ?? req.url ?? '').split('?')[0].startsWith(WEBHOOK_ROUTE_PREFIX);
    app.useBodyParser('raw', { type: (req) => isCallback(req) });
    app.useBodyParser('json', { strict: false, type: (req) => !isCallback(req) });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, exceptionFactory }));
    await startE2eServer(app);
    provider = app.get(MockAsyncCallbackConnector);

    await ensureAgreementPublished(app, AGREEMENT_KEY, 'terms_and_conditions');
    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .send({ settings: { url: `${consumerUrl}/customers`, authorizationHeader: 'Bearer e2e' } })
      .expect(200);
  }, 60000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);
      const onboardingIds = Array.from(createdOnboardingIds);
      const customerIds = Array.from(createdCustomerIds);

      if (onboardingIds.length > 0) {
        await dataSource.query(
          'DELETE FROM customer_data_deliveries WHERE onboarding_id = ANY($1::uuid[])',
          [onboardingIds],
        );
        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [onboardingIds],
        );
        await dataSource.query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [
          [...onboardingIds, ...customerIds],
        ]);
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [
          onboardingIds,
        ]);
      }

      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await dataSource.query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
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

  it('keeps the document expiry, the agreement and the onboarding after the drop', async () => {
    const expiryDay = isoDay(400);
    const { onboardingId, customerId } = await finishWith({ expiresAt: expiryDay });

    const onboarding = await readOnboarding(onboardingId);

    expect(onboarding.status).toBe('approved');
    expect(onboarding.context).toEqual({});
    expect(onboarding.dropped_at).not.toBeNull();

    const customer = await getCustomer(customerId);

    expect(customer.documentExpiry).toEqual({
      expiresAt: expect.stringMatching(new RegExp(`^${expiryDay}`)),
      termless: false,
    });

    const agreements = await http().get(`/v1/admin/customers/${customerId}/agreements`).expect(200);

    expect(agreements.body.items).toHaveLength(1);
    expect(agreements.body.items[0]).toMatchObject({
      key: AGREEMENT_KEY,
      version: expect.any(Number),
      onboardingId,
    });

    const onboardings = await http()
      .get(`/v1/admin/customers/${customerId}/onboardings`)
      .expect(200);

    expect(onboardings.body.items.map((item: { id: string }) => item.id)).toEqual([onboardingId]);

    const audit = await readCustomerAudit(customerId);

    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toEqual({ onboardingId });

    const stored = await readStoredExpiries(onboardingId, customerId);

    expectSealed(stored.onboarding, expiryDay);
    expectSealed(stored.customer, expiryDay);
  });

  it('routes a follow-up onboarding to long_validity for a far-future expiry', async () => {
    const { customerId } = await finishWith({ expiresAt: isoDay(400) });

    await expect(followUp(customerId)).resolves.toBe('long_validity');
  });

  it('routes a follow-up onboarding on the accepted agreement when the expiry is near', async () => {
    const { customerId } = await finishWith({ expiresAt: isoDay(10) });

    await expect(followUp(customerId)).resolves.toBe('terms_on_file');
  });

  it('treats a termless document as valid long enough', async () => {
    const { customerId } = await finishWith({ termless: true });

    expect((await getCustomer(customerId)).documentExpiry).toEqual({
      expiresAt: null,
      termless: true,
    });
    await expect(followUp(customerId)).resolves.toBe('long_validity');
  });

  it('writes nothing for a rejected callback that carries an expiry', async () => {
    const parked = await startParked();

    await postCallback(parked, 'rejected', { expiresAt: isoDay(400) }).expect(204);

    expect((await getCustomer(parked.customerId)).documentExpiry).toBeNull();
    expect(await readCustomerAudit(parked.customerId)).toEqual([]);
  });

  it('copies the expiry to the customer when a manual approval finishes the onboarding', async () => {
    const expiryDay = isoDay(300);
    const parked = await startParked(MANUAL_REVIEW_WORKFLOW_ID, MANUAL_REVIEW_SUBMISSIONS);

    await postCallback(parked, 'accepted', { expiresAt: expiryDay }).expect(204);

    // Waiting for the operator: the onboarding holds the expiry, the customer does not have it yet.
    const waiting = await readOnboarding(parked.onboardingId);

    expect(waiting.status).toBe('awaiting_manual_review');
    expect(waiting.step).toBe('review');
    expect(
      (
        await getApp()
          .get(DataSource)
          .getRepository(OnboardingEntity)
          .findOneByOrFail({ id: parked.onboardingId })
      ).documentExpiry,
    ).toEqual({ expiresAt: expiryDay });
    expect((await getCustomer(parked.customerId)).documentExpiry).toBeNull();
    expect(await readCustomerAudit(parked.customerId)).toEqual([]);

    await http().post(`/v1/onboardings/${parked.onboardingId}/review/approve`).expect(200);

    expect((await readOnboarding(parked.onboardingId)).status).toBe('approved');
    expect((await getCustomer(parked.customerId)).documentExpiry).toEqual({
      expiresAt: expiryDay,
      termless: false,
    });

    const audit = await readCustomerAudit(parked.customerId);

    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toEqual({ onboardingId: parked.onboardingId });

    const stored = await readStoredExpiries(parked.onboardingId, parked.customerId);

    expectSealed(stored.onboarding, expiryDay);
    expectSealed(stored.customer, expiryDay);
  });

  it('keeps the old value when an approved callback carries no expiry', async () => {
    const parked = await startParked();
    const known = { expiresAt: new Date(`${isoDay(200)}T00:00:00.000Z`).toISOString() };

    await getApp().get(DataSource).getRepository(CustomerEntity).update(parked.customerId, {
      documentExpiry: known,
    });
    await postCallback(parked, 'accepted').expect(204);
    await submitOk(parked.onboardingId, {});

    expect((await readOnboarding(parked.onboardingId)).status).toBe('approved');
    expect((await getCustomer(parked.customerId)).documentExpiry).toEqual({
      expiresAt: known.expiresAt,
      termless: false,
    });
    expect(await readCustomerAudit(parked.customerId)).toEqual([]);
  });
});
