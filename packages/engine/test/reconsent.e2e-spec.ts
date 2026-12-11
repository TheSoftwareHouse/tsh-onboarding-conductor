import { randomUUID } from 'node:crypto';
import { createServer, Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { WebhookEventType } from '../src/webhook/webhook-event';
import { startE2eServer } from './e2e-server';

const RUN_TAG = randomUUID().slice(0, 8);
const TERMS_KEY = `e2e-reconsent-${RUN_TAG}`;
const SIGNUP_WORKFLOW_ID = `reconsent-signup-e2e-${RUN_TAG}`;
const RECONSENT_WORKFLOW_ID = `reconsent-e2e-${RUN_TAG}`;
const LENIENT_WORKFLOW_ID = `reconsent-lenient-e2e-${RUN_TAG}`;
const WORKFLOW_IDS = [SIGNUP_WORKFLOW_ID, RECONSENT_WORKFLOW_ID, LENIENT_WORKFLOW_ID];

const originalClientWebhookBaseUrl = process.env.CLIENT_WEBHOOK_BASE_URL;
const originalWorkflowsUsersDir = process.env.WORKFLOWS_USERS_DIR;
const originalAdminAuthEnabled = process.env.ADMIN_AUTH_ENABLED;

const terminalStep = { name: 'finish', type: 'terminal', config: { outcome: 'approved' } };

const consentOnlyWorkflow = (id: string, acceptedTerms: Record<string, unknown>) => ({
  id,
  version: 1,
  initial: 'accept',
  customer: { mode: 'requires-existing' },
  webhook: { notify: { path: 'notify' } },
  agreements: [{ key: TERMS_KEY, step: 'accept', acceptedWhen: 'acceptedTerms' }],
  steps: [
    {
      name: 'accept',
      type: 'form',
      config: { fields: { acceptedTerms } },
      edges: { success: 'finish' },
    },
    terminalStep,
  ],
});

const workflows = [
  {
    id: SIGNUP_WORKFLOW_ID,
    version: 1,
    initial: 'collect',
    webhook: { notify: { path: 'notify' } },
    agreements: [{ key: TERMS_KEY, step: 'collect', acceptedWhen: 'acceptedTerms' }],
    steps: [
      {
        name: 'collect',
        type: 'form',
        config: {
          fields: {
            fullName: { type: 'text', required: true },
            acceptedTerms: { type: 'boolean', required: true },
          },
        },
        edges: { success: 'register' },
      },
      { name: 'register', type: 'create-customer', edges: { success: 'finish' } },
      terminalStep,
    ],
  },
  consentOnlyWorkflow(RECONSENT_WORKFLOW_ID, {
    type: 'boolean',
    required: true,
    validation: { oneOf: [true] },
  }),
  consentOnlyWorkflow(LENIENT_WORKFLOW_ID, { type: 'boolean', required: true }),
];

type CustomerAgreement = { key: string; version: number; onboardingId: string };
type OutboxRow = { event_type: string; payload: { onboarding: { status: string } } };

describe('re-consent with a consent-only workflow (Story 1.7, e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let webhookServer: Server | undefined;
  const onboardingIds = new Set<string>();
  const publishedAgreementIds = new Set<string>();
  const externalId = `e2e-${RUN_TAG}-reconsent`;
  let customerId: string | undefined;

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

    onboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .send(body)
      .expect((response) => expect([200, 201]).toContain(response.status));

  const publish = async (): Promise<{ id: string; version: number }> => {
    const response = await http()
      .post('/v1/admin/agreements')
      .send({ key: TERMS_KEY, type: 'terms_and_conditions' })
      .expect(201);

    publishedAgreementIds.add(response.body.id as string);

    return response.body;
  };

  const customerAgreements = async (customerId: string): Promise<CustomerAgreement[]> =>
    (await http().get(`/v1/admin/customers/${customerId}/agreements`).expect(200)).body.items;

  beforeAll(async () => {
    webhookServer = createServer((_request, response) => {
      response.statusCode = 204;
      response.end();
    });
    await new Promise<void>((resolve) => webhookServer?.listen(0, '127.0.0.1', resolve));
    const address = webhookServer.address();

    if (!address || typeof address === 'string') {
      throw new Error('Unable to resolve local webhook server address');
    }

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-reconsent-workflows-'));
    for (const document of workflows) {
      writeFileSync(
        path.join(workflowsDir, `${document.id}.workflow.json`),
        JSON.stringify(document),
      );
    }

    process.env.ADMIN_AUTH_ENABLED = 'false';
    process.env.CLIENT_WEBHOOK_BASE_URL = `http://127.0.0.1:${address.port}/client-webhook`;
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
      try {
        const dataSource = app.get(DataSource);
        const ids = Array.from(onboardingIds);

        if (ids.length > 0) {
          await dataSource.query(
            'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
            [ids],
          );
          await dataSource.query(
            'DELETE FROM audit_log WHERE resource_type = $1 AND resource_id = ANY($2::text[])',
            ['onboarding', ids],
          );
          await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
        }

        await dataSource.query('DELETE FROM customers WHERE external_id = $1', [externalId]);
        await dataSource.query(
          'DELETE FROM audit_log WHERE resource_type = $1 AND resource_id = ANY($2::text[])',
          ['agreement', Array.from(publishedAgreementIds)],
        );
        await dataSource.query('DELETE FROM agreements WHERE key = $1', [TERMS_KEY]);
        await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [WORKFLOW_IDS]);
      } finally {
        await app.close();
      }
    }

    await new Promise<void>((resolve) =>
      webhookServer ? webhookServer.close(() => resolve()) : resolve(),
    );
    rmSync(workflowsDir, { recursive: true, force: true });

    for (const [name, value] of [
      ['CLIENT_WEBHOOK_BASE_URL', originalClientWebhookBaseUrl],
      ['WORKFLOWS_USERS_DIR', originalWorkflowsUsersDir],
      ['ADMIN_AUTH_ENABLED', originalAdminAuthEnabled],
    ] as const) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('records v2 for an existing customer, keeps v1, and notifies the consumer', async () => {
    // A customer who accepted version 1 at sign-up.
    await publish();
    const signupId = await startOnboarding({
      workflowId: SIGNUP_WORKFLOW_ID,
      customerExternalId: externalId,
    });
    await submit(signupId, { fullName: 'Ada Lovelace', acceptedTerms: true });
    await submit(signupId, {});

    const [customer] = await query<{ id: string }>(
      'SELECT id FROM customers WHERE external_id = $1',
      [externalId],
    );
    expect(customer).toBeDefined();
    customerId = customer.id;
    expect(await customerAgreements(customer.id)).toEqual([
      expect.objectContaining({ key: TERMS_KEY, version: 1, onboardingId: signupId }),
    ]);

    // Version 2 is published.
    const v2 = await publish();
    expect(v2.version).toBe(2);

    // The consent-only workflow runs for that customer and they accept.
    const reconsentId = await startOnboarding({
      workflowId: RECONSENT_WORKFLOW_ID,
      customerId: customer.id,
    });

    // Declining is refused, so the onboarding cannot complete without the new acceptance.
    const declined = await http()
      .post(`/v1/onboardings/${reconsentId}/submit`)
      .send({ acceptedTerms: false })
      .expect(400);
    expect(declined.body.code).toBe('INVALID_STEP_DATA');
    expect((await http().get(`/v1/onboardings/${reconsentId}`).expect(200)).body.currentStep).toBe(
      'accept',
    );

    const accepted = await submit(reconsentId, { acceptedTerms: true });
    expect(accepted.body).toEqual({
      appliedStep: 'accept',
      status: 'approved',
      currentStep: null,
      rejectionReason: null,
    });

    // AC1: v2 accepted, v1 kept in history.
    const acceptance = (version: number, onboardingId: string) => ({
      key: TERMS_KEY,
      type: 'terms_and_conditions',
      version,
      acceptedAt: expect.any(String),
      onboardingId,
    });
    expect(await customerAgreements(customer.id)).toEqual([
      acceptance(2, reconsentId),
      acceptance(1, signupId),
    ]);

    // AC3: the consumer is informed through the existing outbound webhook.
    const outbox = await query<OutboxRow>(
      'SELECT event_type, payload FROM client_webhook_outbox WHERE onboarding_id = $1',
      [reconsentId],
    );
    expect(outbox).toContainEqual(
      expect.objectContaining({
        event_type: WebhookEventType.ONBOARDING_STATE_CHANGED,
        payload: expect.objectContaining({
          onboarding: expect.objectContaining({ status: 'approved' }),
        }),
      }),
    );
  });

  it('refuses to start the consent-only workflow without a customer id (AC2)', async () => {
    const response = await start({ workflowId: RECONSENT_WORKFLOW_ID }).expect(400);

    expect(response.body).toEqual({
      code: 'CUSTOMER_ID_REQUIRED',
      message: 'CUSTOMER_ID_REQUIRED',
    });
  });

  it('approves a declined acceptance and records nothing when the field allows false', async () => {
    if (customerId === undefined) {
      throw new Error('The re-consent test did not create the customer');
    }

    const lenientId = await startOnboarding({ workflowId: LENIENT_WORKFLOW_ID, customerId });
    const declined = await submit(lenientId, { acceptedTerms: false });

    expect(declined.body.status).toBe('approved');
    expect(await customerAgreements(customerId)).not.toContainEqual(
      expect.objectContaining({ onboardingId: lenientId }),
    );
  });
});
