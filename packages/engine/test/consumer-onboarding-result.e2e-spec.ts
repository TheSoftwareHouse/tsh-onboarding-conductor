import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createConsumerApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'consumer-onboarding-result-e2e';
const DROP_WORKFLOW_ID = 'consumer-onboarding-result-drop-e2e';
const CONNECTOR_ID = 'http_customer_data';
const DOCUMENT_FIELD = 'passportDocument';
const FULL_NAME = 'Ada Lovelace';
const KYC_MESSAGE = 'Please send a sharper photo of your passport.';
const KYC_REASON_CODES = ['BLURRY_DOCUMENT', 'LOW_LIGHT'];
/** More than `pg`'s default pool of 10, which has no acquire timeout. */
const SIMULTANEOUS_READS = 15;
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
);

type Reader = (key?: string) => request.Test;
type DroppedOnboarding = { onboardingId: string; documentId: string };

const documentCaptureStep = (success: string) => ({
  name: 'upload_document',
  type: 'document-capture',
  config: { document: 'PASSPORT', contentTypes: ['image/png'] },
  edges: { success },
});

const workflowDocument = () => ({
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
    documentCaptureStep('verdict'),
    {
      name: 'verdict',
      type: 'form',
      config: {
        fields: {
          kycOutcome: { type: 'text', required: false },
          kycReasonCodes: { type: 'array', required: false, items: { type: 'text' } },
          kycCustomerMessage: { type: 'text', required: false },
        },
      },
      edges: { success: 'finish' },
    },
    { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
  ],
});

const dropWorkflowDocument = () => ({
  id: DROP_WORKFLOW_ID,
  version: 1,
  initial: 'collect_name',
  steps: [
    {
      name: 'collect_name',
      type: 'form',
      config: { fields: { fullName: { type: 'text', required: true } } },
      edges: { success: 'register' },
    },
    { name: 'register', type: 'create-customer', edges: { success: 'upload_document' } },
    documentCaptureStep('send'),
    {
      name: 'send',
      type: 'send-customer-data',
      config: { connector: { fieldMapping: { name: 'fullName' } }, localRecord: 'essentials' },
      edges: { success: 'approved' },
    },
    { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
  ],
});

/**
 * Reading an onboarding's result and its documents with an organization API key, end to end: a
 * real onboarding is driven to its end, read back with the key alone, and the audit rows the reads
 * leave are checked against the database. The local record drop runs for real, against a local
 * HTTP server standing in for the client's endpoint.
 */
describe('Consumer onboarding result and documents behind an organization API key (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let consumerServer: Server | undefined;
  let workflowsDir: string;
  let operatorA: Operator;
  let operatorB: Operator;
  let superadmin: Operator;
  let keyA: ConsumerApiKey;
  let keyB: ConsumerApiKey;

  let completed: DroppedOnboarding;
  let dropped: DroppedOnboarding;

  const createdOnboardingIds = new Set<string>();
  const externalIds: string[] = [];
  const runTag = randomUUID().slice(0, 8);

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());

  const startConsumerServer = (): Promise<string> =>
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

  const withKey = (test: request.Test, key?: string): request.Test =>
    key === undefined ? test : test.set(CONSUMER_API_KEY_HEADER, key);

  const readResult = (onboardingId: string): Reader => {
    return (key) => withKey(http().get(`/v1/onboardings/${onboardingId}/result`), key);
  };

  const readDocument =
    (onboardingId: string, documentId: string): Reader =>
    (key) =>
      withKey(http().get(`/v1/onboardings/${onboardingId}/documents/${documentId}`), key);

  const startOnboarding = async (workflowId: string, key: ConsumerApiKey): Promise<string> => {
    // Only a workflow that creates the customer accepts an external id.
    const body: Record<string, string> = { workflowId };

    if (workflowId === DROP_WORKFLOW_ID) {
      body.customerExternalId = `e2e-${runTag}-${externalIds.length}`;
      externalIds.push(body.customerExternalId);
    }

    const response = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, key.key)
      .send(body)
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = async (
    onboardingId: string,
    key: ConsumerApiKey,
    body: Record<string, unknown>,
  ): Promise<void> => {
    const response = await http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set(CONSUMER_API_KEY_HEADER, key.key)
      .send(body);

    expect([200, 201]).toContain(response.status);
  };

  /** Reserves a document, uploads the file to the presigned form and completes the upload. */
  const uploadDocument = async (onboardingId: string, key: ConsumerApiKey): Promise<string> => {
    const reservation = await http()
      .post(`/v1/onboardings/${onboardingId}/documents`)
      .set(CONSUMER_API_KEY_HEADER, key.key)
      .send({ field: DOCUMENT_FIELD, contentType: 'image/png', sizeBytes: PNG_BYTES.length })
      .expect(201);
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
    await http()
      .post(`/v1/onboardings/${onboardingId}/documents/${documentId}/complete`)
      .set(CONSUMER_API_KEY_HEADER, key.key)
      .send({})
      .expect((response) => expect([200, 201]).toContain(response.status));

    return documentId;
  };

  const driveToEnd = async (key: ConsumerApiKey): Promise<DroppedOnboarding> => {
    const onboardingId = await startOnboarding(WORKFLOW_ID, key);

    await submit(onboardingId, key, { fullName: FULL_NAME });

    const documentId = await uploadDocument(onboardingId, key);

    await submit(onboardingId, key, { [DOCUMENT_FIELD]: documentId });
    await submit(onboardingId, key, {
      kycOutcome: 'retry',
      kycReasonCodes: KYC_REASON_CODES,
      kycCustomerMessage: KYC_MESSAGE,
    });

    return { onboardingId, documentId };
  };

  /** Runs the real drop: an essentials send step that finishes the onboarding. */
  const driveToDrop = async (key: ConsumerApiKey): Promise<DroppedOnboarding> => {
    const onboardingId = await startOnboarding(DROP_WORKFLOW_ID, key);

    await submit(onboardingId, key, { fullName: FULL_NAME });
    await submit(onboardingId, key, {});

    const documentId = await uploadDocument(onboardingId, key);

    await submit(onboardingId, key, { [DOCUMENT_FIELD]: documentId });
    await submit(onboardingId, key, {});

    return { onboardingId, documentId };
  };

  /** Through the entity, so the transformer decrypts `metadata` (ADR 0068). */
  const readAudit = (onboardingId: string, action: string): Promise<AuditLogEntity[]> =>
    getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({
        where: { resourceId: onboardingId, action },
        order: { occurredAt: 'ASC', id: 'ASC' },
      });

  const expectApiKeyRequired = (response: request.Response) => {
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('API_KEY_REQUIRED');
  };

  beforeAll(async () => {
    const consumerUrl = await startConsumerServer();

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-consumer-result-workflows-'));

    for (const document of [workflowDocument(), dropWorkflowDocument()]) {
      writeFileSync(
        path.join(workflowsDir, `${document.id}.workflow.json`),
        JSON.stringify(document),
      );
    }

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

    await getApp().get(DataSource).query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
    superadmin = await createOperator(getApp(), { platformRole: 'superadmin', twoFactor: true });
    operatorA = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    operatorB = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    keyA = await createConsumerApiKey(getApp(), operatorA);
    keyB = await createConsumerApiKey(getApp(), operatorB);

    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .set('Cookie', superadmin.cookie)
      .send({ settings: { url: `${consumerUrl}/customers`, authorizationHeader: 'Bearer e2e' } })
      .expect(200);

    completed = await driveToEnd(keyA);
    dropped = await driveToDrop(keyA);
  }, 90000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        // `onboardings.organization_id` is ON DELETE RESTRICT, so the onboardings go before the
        // organizations that `deleteOperators` removes.
        await dataSource.query(
          'DELETE FROM customer_data_deliveries WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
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

      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await dataSource.query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [
        [WORKFLOW_ID, DROP_WORKFLOW_ID],
      ]);
      await deleteConsumerApiKeys(getApp());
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

  it('reads the status, steps, data, documents and verdict with the key alone (AC1, AC3)', async () => {
    const response = await readResult(completed.onboardingId)(keyA.key).expect(200);
    const body = response.body;

    expect(body).toMatchObject({
      onboardingId: completed.onboardingId,
      workflowId: WORKFLOW_ID,
      status: 'approved',
      localRecordDropped: false,
      localRecordDroppedAt: null,
    });
    expect(body.steps.items.length).toBeGreaterThan(0);
    expect(body.steps.items[body.steps.items.length - 1].current).toBe(true);
    expect(body.steps.truncated).toBe(false);
    expect(body.data.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'fullName', value: FULL_NAME })]),
    );
    expect(body.documents).toEqual([
      {
        documentId: completed.documentId,
        stepName: 'upload_document',
        fieldName: DOCUMENT_FIELD,
        contentType: 'image/png',
        sizeBytes: PNG_BYTES.length,
        completedAt: expect.any(String),
      },
    ]);
    expect(body.verdict).toEqual({
      outcome: 'retry',
      reasonCodes: KYC_REASON_CODES,
      customerMessage: KYC_MESSAGE,
    });
  });

  it('returns a listed document as the uploaded bytes, never cached (AC2)', async () => {
    const response = await readDocument(
      completed.onboardingId,
      completed.documentId,
    )(keyA.key)
      .responseType('blob')
      .expect(200);

    expect(Buffer.from(response.body as Buffer).equals(PNG_BYTES)).toBe(true);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toContain(completed.documentId);
  });

  it('refuses both routes without a key, with an unknown key and with a revoked key (AC4)', async () => {
    const revoked = await createConsumerApiKey(getApp(), operatorA);

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', operatorA.cookie)
      .send({ keyId: revoked.id, configId: 'organization' })
      .expect(200);

    const readers = [
      readResult(completed.onboardingId),
      readDocument(completed.onboardingId, completed.documentId),
    ];

    for (const reader of readers) {
      for (const key of [undefined, 'osk_unknown', revoked.key]) {
        expectApiKeyRequired(await reader(key));
      }
    }
  });

  it("answers another organization's onboarding exactly as an unknown one (AC4)", async () => {
    const foreignResult = await readResult(completed.onboardingId)(keyB.key).expect(404);
    const unknownResult = await readResult(randomUUID())(keyB.key).expect(404);

    expect(foreignResult.body).toEqual(unknownResult.body);
    expect(foreignResult.body.code).toBe('ONBOARDING_NOT_FOUND');

    const foreignDocument = await readDocument(
      completed.onboardingId,
      completed.documentId,
    )(keyB.key).expect(404);
    const unknownDocument = await readDocument(
      randomUUID(),
      completed.documentId,
    )(keyB.key).expect(404);

    expect(foreignDocument.body).toEqual(unknownDocument.body);
    expect(foreignDocument.body.code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('answers an unknown document and a document of the dropped onboarding with DOCUMENT_NOT_FOUND (AC4)', async () => {
    const unknown = await readDocument(completed.onboardingId, randomUUID())(keyA.key).expect(404);
    const droppedDocument = await readDocument(
      dropped.onboardingId,
      dropped.documentId,
    )(keyA.key).expect(404);

    expect(unknown.body.code).toBe('DOCUMENT_NOT_FOUND');
    expect(droppedDocument.body.code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('answers only the essentials once the local record was dropped, and says so (AC5)', async () => {
    const response = await readResult(dropped.onboardingId)(keyA.key).expect(200);

    expect(response.body).toMatchObject({
      status: 'approved',
      localRecordDropped: true,
      localRecordDroppedAt: expect.any(String),
      data: null,
      verdict: null,
      documents: [],
    });
    expect(response.body.steps.items.length).toBeGreaterThan(0);
    expect(response.body.steps.items[response.body.steps.items.length - 1].current).toBe(true);
  });

  it("audits each read under the key's label, with no submitted value, and a refusal writes no row (AC7)", async () => {
    const { onboardingId, documentId } = await driveToEnd(keyA);

    await readResult(onboardingId)(keyA.key).expect(200);
    await readDocument(onboardingId, documentId)(keyA.key).expect(200);

    // Refused calls: another organization's key, an unknown key and an unknown document.
    await readResult(onboardingId)(keyB.key).expect(404);
    await readDocument(onboardingId, documentId)(keyB.key).expect(404);
    await readResult(onboardingId)('osk_unknown').expect(401);
    await readDocument(onboardingId, randomUUID())(keyA.key).expect(404);

    const resultRows = await readAudit(onboardingId, 'onboarding.result_read');
    const documentRows = await readAudit(onboardingId, 'onboarding.document_read');

    expect(resultRows).toHaveLength(1);
    expect(documentRows).toHaveLength(1);

    for (const row of [...resultRows, ...documentRows]) {
      expect(row).toMatchObject({
        actorType: 'api_key',
        actorId: keyA.id,
        resourceId: onboardingId,
      });
      expect(row.metadata).toMatchObject({
        apiKeyName: keyA.name,
        organizationId: operatorA.organizationId,
      });

      const serialized = JSON.stringify([row.metadata, row.before, row.after]);

      for (const value of [FULL_NAME, KYC_MESSAGE, ...KYC_REASON_CODES]) {
        expect(serialized).not.toContain(value);
      }
    }

    expect(documentRows[0].metadata).toMatchObject({ documentId });
  });

  // Last, so its read rows cannot skew the counts above. A read that took a second pool connection
  // while holding its transaction's would leave every request here waiting forever.
  it('answers more simultaneous reads than the database pool holds', async () => {
    const responses = await Promise.all(
      Array.from({ length: SIMULTANEOUS_READS }, () =>
        readResult(completed.onboardingId)(keyA.key),
      ),
    );

    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: SIMULTANEOUS_READS }, () => 200),
    );
  });
});
