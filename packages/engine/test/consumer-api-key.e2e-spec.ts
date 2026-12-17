import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createConsumerApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'consumer-api-key-e2e';
const DOCUMENT_FIELD = 'passportDocument';
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
);

type Route = { name: string; send: (key?: string) => request.Test };

/**
 * The five consumer routes behind an organization API key, end to end with real better-auth: the
 * key is created, revoked and disabled over the plugin's own HTTP routes, and the organization it
 * resolves to is read back from the database.
 */
describe('Consumer routes behind an organization API key (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let operatorA: Operator;
  let operatorB: Operator;
  let keyA: ConsumerApiKey;
  let keyB: ConsumerApiKey;

  const createdOnboardingIds = new Set<string>();

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const withKey = (test: request.Test, key?: string): request.Test =>
    key === undefined ? test : test.set(CONSUMER_API_KEY_HEADER, key);

  const start = (key?: string) =>
    withKey(http().post('/v1/onboardings'), key).send({
      workflowId: WORKFLOW_ID,
    });

  const startOk = async (key: ConsumerApiKey): Promise<string> => {
    const response = await start(key.key).expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const readState = (onboardingId: string, key?: string) =>
    withKey(http().get(`/v1/onboardings/${onboardingId}/state`), key);

  const submit = (onboardingId: string, body: Record<string, unknown>, key?: string) =>
    withKey(http().post(`/v1/onboardings/${onboardingId}/submit`), key).send(body);

  const reserve = (onboardingId: string, key?: string) =>
    withKey(http().post(`/v1/onboardings/${onboardingId}/documents`), key).send({
      field: DOCUMENT_FIELD,
      contentType: 'image/png',
      sizeBytes: PNG_BYTES.length,
    });

  const complete = (onboardingId: string, documentId: string, key?: string) =>
    withKey(
      http().post(`/v1/onboardings/${onboardingId}/documents/${documentId}/complete`),
      key,
    ).send({});

  const routes = (): Route[] => {
    const id = randomUUID();

    return [
      { name: 'start', send: (key) => start(key) },
      { name: 'state', send: (key) => readState(id, key) },
      { name: 'submit', send: (key) => submit(id, {}, key) },
      { name: 'reserve a document', send: (key) => reserve(id, key) },
      { name: 'complete a document', send: (key) => complete(id, randomUUID(), key) },
    ];
  };

  /** Reserves a document with `key` and uploads the file to the presigned form. */
  const reserveAndUpload = async (onboardingId: string, key: ConsumerApiKey): Promise<string> => {
    const reservation = await reserve(onboardingId, key.key).expect(201);
    const { documentId, upload } = reservation.body as {
      documentId: string;
      upload: { url: string; fields: Record<string, string> };
    };
    const form = new FormData();

    for (const [name, value] of Object.entries(upload.fields)) {
      form.append(name, value);
    }

    form.append('file', new Blob([new Uint8Array(PNG_BYTES)], { type: 'image/png' }), 'p.png');
    expect((await fetch(upload.url, { method: 'POST', body: form })).ok).toBe(true);

    return documentId;
  };

  const expectApiKeyRequired = (response: request.Response) => {
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('API_KEY_REQUIRED');
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-consumer-api-key-workflows-'));
    const document = {
      id: WORKFLOW_ID,
      version: 1,
      initial: 'collect_name',
      steps: [
        {
          name: 'collect_name',
          type: 'form',
          config: { fields: { fullName: { type: 'text', required: true } } },
          edges: { success: 'upload_document' },
        },
        {
          name: 'upload_document',
          type: 'document-capture',
          config: { document: 'PASSPORT', contentTypes: ['image/png'] },
          edges: { success: 'finish' },
        },
        { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
      ],
    };

    writeFileSync(
      path.join(workflowsDir, `${document.id}.workflow.json`),
      JSON.stringify(document),
    );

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

    operatorA = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
    operatorB = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
    keyA = await createConsumerApiKey(app, operatorA);
    keyB = await createConsumerApiKey(app, operatorB);
  }, 60000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        // `onboardings.organization_id` is ON DELETE RESTRICT, so the onboardings go before the
        // organizations that `deleteOperators` removes.
        await dataSource.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query(
          'DELETE FROM onboarding_documents WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [ids]);
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      await deleteConsumerApiKeys(app);
      await deleteOperators(app);
      await dataSource.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it.each(['missing', 'unknown'])('refuses each of the five routes with a %s key', async (kind) => {
    for (const route of routes()) {
      const response = await route.send(kind === 'missing' ? undefined : 'osk_unknown');

      expectApiKeyRequired(response);
    }
  });

  it('refuses a revoked key and a disabled key', async () => {
    const revoked = await createConsumerApiKey(getApp(), operatorA);
    const disabled = await createConsumerApiKey(getApp(), operatorA);

    await startOk(revoked);
    await startOk(disabled);

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', operatorA.cookie)
      .send({ keyId: revoked.id, configId: 'organization' })
      .expect(200);
    await http()
      .post('/v1/auth/api-key/update')
      .set('Cookie', operatorA.cookie)
      .send({ keyId: disabled.id, configId: 'organization', enabled: false })
      .expect(200);

    for (const key of [revoked, disabled]) {
      for (const route of routes()) {
        expectApiKeyRequired(await route.send(key.key));
      }
    }
  });

  it("starts an onboarding in the key's organization", async () => {
    const onboardingIdA = await startOk(keyA);
    const onboardingIdB = await startOk(keyB);

    const rows = await query<{ id: string; organization_id: string }>(
      'SELECT id, organization_id FROM onboardings WHERE id = ANY($1::uuid[])',
      [[onboardingIdA, onboardingIdB]],
    );
    const organizationOf = (id: string) => rows.find((row) => row.id === id)?.organization_id;

    expect(organizationOf(onboardingIdA)).toBe(operatorA.organizationId);
    expect(organizationOf(onboardingIdB)).toBe(operatorB.organizationId);
  });

  it("answers another organization's onboarding exactly as an unknown id, and still serves its own", async () => {
    const onboardingId = await startOk(keyA);
    const unknownId = randomUUID();

    const foreignState = await readState(onboardingId, keyB.key).expect(404);
    const unknownState = await readState(unknownId, keyB.key).expect(404);
    const foreignSubmit = await submit(onboardingId, { fullName: 'Ada Lovelace' }, keyB.key).expect(
      404,
    );
    const unknownSubmit = await submit(unknownId, { fullName: 'Ada Lovelace' }, keyB.key).expect(
      404,
    );

    expect(foreignState.body).toEqual(unknownState.body);
    expect(foreignState.body.code).toBe('ONBOARDING_NOT_FOUND');
    expect(foreignSubmit.body).toEqual(unknownSubmit.body);
    expect(foreignSubmit.body.code).toBe('ONBOARDING_NOT_FOUND');

    await readState(onboardingId, keyA.key).expect(200);
    await submit(onboardingId, { fullName: 'Ada Lovelace' }, keyA.key).expect(201);

    const foreignReserve = await reserve(onboardingId, keyB.key).expect(404);
    const unknownReserve = await reserve(unknownId, keyB.key).expect(404);

    expect(foreignReserve.body).toEqual(unknownReserve.body);
    expect(foreignReserve.body.code).toBe('DOCUMENT_UPLOAD_NOT_FOUND');

    const documentId = await reserveAndUpload(onboardingId, keyA);
    const foreignComplete = await complete(onboardingId, documentId, keyB.key).expect(404);
    const unknownComplete = await complete(unknownId, documentId, keyB.key).expect(404);

    expect(foreignComplete.body).toEqual(unknownComplete.body);
    expect(foreignComplete.body.code).toBe('DOCUMENT_UPLOAD_NOT_FOUND');

    await complete(onboardingId, documentId, keyA.key).expect((response) =>
      expect([200, 201]).toContain(response.status),
    );
  });

  it('does not ask for a key on health or on a webhook callback', async () => {
    await http().get('/v1/health/live').expect(200);

    // Whatever the unknown provider gets answered with, it is not a refusal for a missing key.
    const callback = await http().post('/v1/webhooks/unknown-provider/callback').send({});

    expect(callback.body.code).not.toBe('API_KEY_REQUIRED');
  });

  it('does not let a key stand in for an admin session', async () => {
    const response = await http().get('/v1/admin/session').set(CONSUMER_API_KEY_HEADER, keyA.key);

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('ADMIN_SESSION_REQUIRED');
  });
});
