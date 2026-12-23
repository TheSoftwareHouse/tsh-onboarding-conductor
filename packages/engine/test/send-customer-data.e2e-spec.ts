import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import {
  CONSUMER_API_KEY_HEADER,
  createDefaultOrganizationApiKey,
  deleteConsumerApiKeys,
  type ConsumerApiKey,
} from './consumer-api-key.support';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { CustomerEntity } from '../src/customers/entity/customer.entity';
import { OnboardingEntity } from '../src/onboardings/entity/onboarding.entity';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'send-customer-data-e2e';
const CONNECTOR_ID = 'http_customer_data';
const AUTHORIZATION = 'Bearer e2e-send-customer-data-token';
const DROP_WORKFLOW_ID = 'send-customer-data-drop-e2e';
const LATER_WORKFLOW_ID = 'send-customer-data-later-e2e';
const CONTINUE_WORKFLOW_ID = 'send-customer-data-continue-e2e';
const FILE_CONNECTOR_ID = 'object_storage_customer_data';
const FILE_WORKFLOW_ID = 'send-customer-data-file-e2e';
const FILE_ESSENTIALS_WORKFLOW_ID = 'send-customer-data-file-essentials-e2e';
const KEPT_CONNECTOR_ID = 'conductor_customer_data';
const KEPT_FIXTURE_ID = 'send-customer-data-kept';
const KEPT_NAME_ONLY_WORKFLOW_ID = 'send-customer-data-kept-name-only-e2e';
const KEPT_FALLBACK_WORKFLOW_ID = 'send-customer-data-kept-fallback-e2e';
const KEPT_ALIAS_WORKFLOW_ID = 'send-customer-data-kept-alias-e2e';
const ENVELOPE_MARKER = '__tsh_enc';
const SETTINGS_URL = '/v1/admin/organization/settings';
const SHORT_TIMEOUT_MS = 300;
const WAIT_TIMEOUT_MS = 5000;
const WAIT_POLL_INTERVAL_MS = 50;
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
);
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

const sendWorkflow = (
  id: string,
  steps: Record<string, unknown>[],
  root: Record<string, unknown> = {},
) => ({
  id,
  version: 1,
  initial: steps[0].name,
  ...root,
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
const sendStepWith = (
  name: string,
  success: string,
  options: { localRecord?: 'full' | 'essentials'; errorHandler?: 'continue_on_error' } = {},
) => ({
  name,
  type: 'send-customer-data',
  config: {
    connector: {
      fieldMapping: { name: 'fullName' },
      ...(options.errorHandler && { errorHandler: options.errorHandler }),
    },
    ...(options.localRecord && { localRecord: options.localRecord }),
  },
  edges: { success },
});
const approvedStep = { name: 'approved', type: 'terminal', config: { outcome: 'approved' } };

const registerStep = (success: string) => ({ ...createStep, edges: { success } });

const dropWorkflowSteps = (agreementKey: string) =>
  sendWorkflow(
    DROP_WORKFLOW_ID,
    [
      { ...formStep, edges: { success: 'register' } },
      registerStep('accept_terms'),
      {
        name: 'accept_terms',
        type: 'consents',
        config: { consents: [{ key: 'terms', acknowledgement: 'accepted' }] },
        edges: { success: 'upload_document' },
      },
      {
        name: 'upload_document',
        type: 'document-capture',
        config: { document: 'PASSPORT', contentTypes: ['image/png'] },
        edges: { success: 'send' },
      },
      sendStepWith('send', 'approved', { localRecord: 'essentials' }),
      approvedStep,
    ],
    { agreements: [{ key: agreementKey, step: 'accept_terms', acceptedWhen: 'termsAccepted' }] },
  );

const laterWorkflow = () =>
  sendWorkflow(LATER_WORKFLOW_ID, [
    formStep,
    registerStep('send'),
    sendStepWith('send', 'send_again', { localRecord: 'essentials' }),
    sendStepWith('send_again', 'approved'),
    approvedStep,
  ]);

const fileFormStep = {
  name: 'collect_name',
  type: 'form',
  config: {
    fields: {
      fullName: { type: 'text', required: true },
      // Required: send-customer-data has no optional mapping, so a mapped field that was never
      // submitted fails the send.
      note: { type: 'text', required: true },
    },
  },
  edges: { success: 'register' },
};

const fileSendStep = (
  name: string,
  format: 'json' | 'csv',
  success: string,
  localRecord?: 'essentials',
) => ({
  name,
  type: 'send-customer-data',
  config: {
    connector: {
      id: FILE_CONNECTOR_ID,
      config: { format },
      fieldMapping: { name: 'fullName', note: 'note' },
    },
    ...(localRecord && { localRecord }),
  },
  edges: { success },
});

const fileWorkflow = () =>
  sendWorkflow(FILE_WORKFLOW_ID, [
    fileFormStep,
    registerStep('send_json'),
    fileSendStep('send_json', 'json', 'send_csv'),
    fileSendStep('send_csv', 'csv', 'approved'),
    approvedStep,
  ]);

const fileEssentialsWorkflow = () =>
  sendWorkflow(FILE_ESSENTIALS_WORKFLOW_ID, [
    fileFormStep,
    registerStep('send'),
    fileSendStep('send', 'json', 'approved', 'essentials'),
    approvedStep,
  ]);

const keptSendStep = (
  binding: Record<string, unknown>,
  fieldMapping: Record<string, string> = { name: 'fullName' },
) => ({
  name: 'send',
  type: 'send-customer-data',
  config: {
    connector: { ...binding, fieldMapping },
    localRecord: 'essentials',
  },
  edges: { success: 'approved' },
});

// A typed workflow of the suite's own: the fixture maps three keys, these map one, and the
// fallback pair is an HTTP primary with the Conductor as its stand-in, which no fixture expresses.
const keptNameOnlyWorkflow = () =>
  sendWorkflow(KEPT_NAME_ONLY_WORKFLOW_ID, [
    fileFormStep,
    { ...createStep, config: { acceptExisting: true }, edges: { success: 'send' } },
    keptSendStep({ id: KEPT_CONNECTOR_ID }),
    approvedStep,
  ]);

// Maps a key the fixture does not, so two onboardings of one customer keep disjoint keys.
const keptAliasWorkflow = () =>
  sendWorkflow(KEPT_ALIAS_WORKFLOW_ID, [
    fileFormStep,
    { ...createStep, config: { acceptExisting: true }, edges: { success: 'send' } },
    keptSendStep({ id: KEPT_CONNECTOR_ID }, { alias: 'fullName' }),
    approvedStep,
  ]);

const keptFallbackWorkflow = () =>
  sendWorkflow(KEPT_FALLBACK_WORKFLOW_ID, [
    formStep,
    registerStep('send'),
    keptSendStep({ fallback: [{ id: KEPT_CONNECTOR_ID }] }),
    approvedStep,
  ]);

const continueWorkflow = () =>
  sendWorkflow(CONTINUE_WORKFLOW_ID, [
    formStep,
    registerStep('send'),
    sendStepWith('send', 'approved', {
      localRecord: 'essentials',
      errorHandler: 'continue_on_error',
    }),
    approvedStep,
  ]);

describe('send-customer-data (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let consumerServer: Server | undefined;
  let consumerUrl: string;
  let workflowsDir: string;
  let operator: Operator;
  let orgAdmin: Operator;

  let behaviour: Behaviour = 'ok';
  const capturedRequests: CapturedRequest[] = [];
  const createdOnboardingIds = new Set<string>();
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];
  const agreementKey = `e2e-send-terms-${runTag}`;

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

  let consumerKey: ConsumerApiKey;

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[]): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const startOnboarding = async (workflowId = WORKFLOW_ID): Promise<string> => {
    const externalId = `e2e-${runTag}-${externalIds.length}`;

    externalIds.push(externalId);

    const response = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({ workflowId, customerExternalId: externalId })
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const startOnboardingForCustomer = async (
    workflowId: string,
    customerId: string,
  ): Promise<string> => {
    const response = await http()
      .post('/v1/onboardings')
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({ workflowId, customerId })
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  const submit = (onboardingId: string, body: Record<string, unknown>) =>
    http()
      .post(`/v1/onboardings/${onboardingId}/submit`)
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body));

  const submitOk = async (onboardingId: string, body: Record<string, unknown>) => {
    const response = await submit(onboardingId, body);

    expect([200, 201]).toContain(response.status);

    return response;
  };

  /** Starts an onboarding and brings it to the sending step, customer created. */
  const startAtSendStep = async (workflowId = WORKFLOW_ID): Promise<string> => {
    const onboardingId = await startOnboarding(workflowId);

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

  // Through the entity, so the transformer decrypts `metadata` (ADR 0068).
  const readAudit = async (onboardingId: string, action: string): Promise<AuditRow[]> => {
    const rows = await getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({
        where: { resourceId: onboardingId, action },
        order: { occurredAt: 'ASC', id: 'ASC' },
      });

    return rows.map((row) => ({
      action: row.action,
      metadata: row.metadata as Record<string, unknown>,
    }));
  };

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

  const waitUntil = async (condition: () => Promise<boolean>, what: string): Promise<void> => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;

    while (!(await condition())) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${what}`);
      }

      await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_INTERVAL_MS));
    }
  };

  // Read through the entity, so the transformer decrypts `context` (ADR 0068): the column holds an
  // envelope, never the plain JSON.
  const readRecord = async (onboardingId: string) => {
    const row = await getApp()
      .get(DataSource)
      .getRepository(OnboardingEntity)
      .findOneByOrFail({ id: onboardingId });

    return {
      context: row.context as Record<string, unknown>,
      dropped_at: row.localRecordDroppedAt,
    };
  };

  const readDocuments = (onboardingId: string) =>
    query<{ id: string; erased_at: Date | null }>(
      'SELECT id, erased_at FROM onboarding_documents WHERE onboarding_id = $1',
      [onboardingId],
    );

  const storageObjectExists = async (objectKey: string): Promise<boolean> => {
    const client = new S3Client({
      region: 'us-east-1',
      endpoint: process.env.STORAGE_S3_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.STORAGE_S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.STORAGE_S3_SECRET_ACCESS_KEY ?? '',
      },
    });

    try {
      await client.send(
        new HeadObjectCommand({ Bucket: process.env.STORAGE_S3_BUCKET, Key: objectKey }),
      );

      return true;
    } catch {
      return false;
    }
  };

  const uploadPassport = async (onboardingId: string): Promise<string> => {
    const reservation = await http()
      .post(`/v1/onboardings/${onboardingId}/documents`)
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({ field: 'passportDocument', contentType: 'image/png', sizeBytes: PNG_BYTES.length })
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
      .set(CONSUMER_API_KEY_HEADER, consumerKey.key)
      .send({})
      .expect((response) => expect([200, 201]).toContain(response.status));

    return documentId;
  };

  /** Brings a drop-workflow onboarding to its send step with a document and an accepted agreement. */
  const startDropAtSendStep = async (): Promise<{ onboardingId: string; documentId: string }> => {
    const onboardingId = await startOnboarding(DROP_WORKFLOW_ID);

    await submitOk(onboardingId, { fullName: 'Ada Lovelace' });
    await submitOk(onboardingId, {});
    await submitOk(onboardingId, { termsAccepted: true });

    const documentId = await uploadPassport(onboardingId);

    await submitOk(onboardingId, { passportDocument: documentId });

    return { onboardingId, documentId };
  };

  const setOrganizationLocalRecord = (localRecord: 'full' | 'essentials') =>
    http().patch(SETTINGS_URL).set('Cookie', orgAdmin.cookie).send({ localRecord }).expect(200);

  beforeAll(async () => {
    consumerUrl = await startConsumerServer();

    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-send-customer-data-workflows-'));
    const workflows = [
      sendWorkflow(WORKFLOW_ID, [formStep, createStep, sendStep, approvedStep]),
      dropWorkflowSteps(agreementKey),
      laterWorkflow(),
      continueWorkflow(),
      fileWorkflow(),
      fileEssentialsWorkflow(),
      keptNameOnlyWorkflow(),
      keptFallbackWorkflow(),
      keptAliasWorkflow(),
    ];

    for (const workflow of workflows) {
      writeFileSync(
        path.join(workflowsDir, `${workflow.id}.workflow.json`),
        JSON.stringify(workflow),
      );
    }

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
    orgAdmin = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    consumerKey = await createDefaultOrganizationApiKey(getApp());

    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .set('Cookie', operator.cookie)
      .send({ settings: { url: `${consumerUrl}/customers`, authorizationHeader: AUTHORIZATION } })
      .expect(200);
    await http()
      .post('/v1/admin/agreements')
      .set('Cookie', operator.cookie)
      .send({ key: agreementKey, type: 'terms_and_conditions' })
      .expect(201);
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
        await dataSource.query(
          'DELETE FROM onboarding_documents WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      await dataSource.query('DELETE FROM agreements WHERE key = $1', [agreementKey]);

      if (externalIds.length > 0) {
        await dataSource.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await dataSource.query('DELETE FROM connectors WHERE id = ANY($1::text[])', [
        [CONNECTOR_ID, FILE_CONNECTOR_ID],
      ]);
      await dataSource.query('DELETE FROM workflows WHERE key = ANY($1::text[])', [
        [
          WORKFLOW_ID,
          DROP_WORKFLOW_ID,
          LATER_WORKFLOW_ID,
          CONTINUE_WORKFLOW_ID,
          FILE_WORKFLOW_ID,
          FILE_ESSENTIALS_WORKFLOW_ID,
          KEPT_NAME_ONLY_WORKFLOW_ID,
          KEPT_FALLBACK_WORKFLOW_ID,
          KEPT_ALIAS_WORKFLOW_ID,
        ],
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

  describe('local record', () => {
    // The table exactly as found, so the suite leaves no settings row behind where there was none:
    // a stray row blocks suites that delete every organization (default-organization.e2e-spec.ts).
    let savedSettingsRows: {
      organization_id: string;
      local_record: string;
      general_notification_url: string | null;
      updated_at: Date;
    }[];

    beforeAll(async () => {
      savedSettingsRows = await query(
        'SELECT organization_id, local_record, general_notification_url, updated_at FROM organization_settings',
        [],
      );
      await setOrganizationLocalRecord('full');
    });

    afterAll(async () => {
      await query('DELETE FROM organization_settings', []);

      for (const row of savedSettingsRows) {
        await query(
          `INSERT INTO organization_settings
             (organization_id, local_record, general_notification_url, updated_at)
           VALUES ($1, $2, $3, $4)`,
          [row.organization_id, row.local_record, row.general_notification_url, row.updated_at],
        );
      }
    });

    it('drops the context, the documents and the objects when an essentials send is followed by the finish', async () => {
      const { onboardingId, documentId } = await startDropAtSendStep();
      const objectKeys = ['staged', 'final'].map(
        (name) => `onboardings/${onboardingId}/${documentId}/${name}`,
      );

      expect(await Promise.all(objectKeys.map(storageObjectExists))).toContain(true);

      await submitOk(onboardingId, {});

      expect((await readOnboarding(onboardingId)).status).toBe('approved');

      const record = await readRecord(onboardingId);

      expect(record.context).toEqual({});
      expect(record.dropped_at).not.toBeNull();

      await waitUntil(
        async () => (await readDocuments(onboardingId)).every((row) => row.erased_at !== null),
        'the documents to be erased',
      );
      expect(await readDocuments(onboardingId)).toEqual([
        { id: documentId, erased_at: expect.any(Date) },
      ]);
      await waitUntil(
        async () => !(await Promise.all(objectKeys.map(storageObjectExists))).includes(true),
        'the objects to be deleted',
      );

      const audit = await readAudit(onboardingId, 'customer_data.local_record_dropped');

      expect(audit).toHaveLength(1);
    });

    it('lets a later step still map a field after an essentials send, and drops nothing before the finish', async () => {
      const onboardingId = await startAtSendStep(LATER_WORKFLOW_ID);

      await submitOk(onboardingId, {});

      expect((await readOnboarding(onboardingId)).step).toBe('send_again');
      expect((await readRecord(onboardingId)).dropped_at).toBeNull();
      expect((await readRecord(onboardingId)).context).toMatchObject({ fullName: 'Ada Lovelace' });

      await submitOk(onboardingId, {});

      expect(capturedRequests).toHaveLength(2);
      expect(capturedRequests[1].body.data).toEqual({ name: 'Ada Lovelace' });
      expect((await readOnboarding(onboardingId)).status).toBe('approved');
      expect((await readRecord(onboardingId)).dropped_at).not.toBeNull();
    });

    it('applies the organization setting to a step without a choice', async () => {
      await setOrganizationLocalRecord('essentials');

      const dropped = await startAtSendStep();

      await submitOk(dropped, {});
      expect((await readRecord(dropped)).context).toEqual({});
      expect((await readRecord(dropped)).dropped_at).not.toBeNull();

      await setOrganizationLocalRecord('full');

      const kept = await startAtSendStep();

      await submitOk(kept, {});
      expect((await readRecord(kept)).context).toMatchObject({ fullName: 'Ada Lovelace' });
      expect((await readRecord(kept)).dropped_at).toBeNull();
      expect(await readAudit(kept, 'customer_data.local_record_dropped')).toHaveLength(0);
    });

    it('drops nothing when a continue_on_error send fails and leaves no delivery', async () => {
      behaviour = 'unavailable';

      const onboardingId = await startAtSendStep(CONTINUE_WORKFLOW_ID);

      await submitOk(onboardingId, {});

      expect((await readOnboarding(onboardingId)).status).toBe('approved');
      expect(await readDeliveries(onboardingId)).toEqual([]);

      const record = await readRecord(onboardingId);

      expect(record.context).toMatchObject({ fullName: 'Ada Lovelace' });
      expect(record.dropped_at).toBeNull();
    });

    it('reports localRecordDroppedAt and no values for a dropped onboarding', async () => {
      const { onboardingId } = await startDropAtSendStep();

      await submitOk(onboardingId, {});

      const { customer_id: customerId } = await readOnboarding(onboardingId);
      const response = await http()
        .get(`/v1/admin/customers/${customerId}/data`)
        .set('Cookie', operator.cookie)
        .expect(200);
      const [entry] = response.body.onboardings;

      expect(entry.onboardingId).toBe(onboardingId);
      expect(entry.localRecordDroppedAt).toEqual(expect.any(String));
      expect(entry.otherData).toBeNull();
      expect(JSON.stringify(response.body)).not.toContain('Ada Lovelace');
    });

    it('still lists an agreement accepted before the drop', async () => {
      const { onboardingId } = await startDropAtSendStep();

      await submitOk(onboardingId, {});

      const { customer_id: customerId } = await readOnboarding(onboardingId);
      const response = await http()
        .get(`/v1/admin/customers/${customerId}/agreements`)
        .set('Cookie', operator.cookie)
        .expect(200);

      expect((await readRecord(onboardingId)).dropped_at).not.toBeNull();
      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0]).toMatchObject({ onboardingId });
    });
  });

  describe('file delivery (object_storage_customer_data)', () => {
    const prefix = `e2e-customer-data/${randomUUID()}`;
    // The engine's ConfigModule loads `.env` into `process.env` only when the app boots, after the
    // tests are collected, so the storage settings are read in `beforeAll`, not here.
    let engineBucket: string;
    let fileStorage: S3Client;

    const setFileSettings = (settings: Record<string, string>) =>
      http()
        // `replace=true`: a body that leaves out the stored `prefix` must drop it, not be refused.
        .put(`/v1/admin/connectors/${FILE_CONNECTOR_ID}?replace=true`)
        .set('Cookie', operator.cookie)
        .send({ settings })
        .expect(200);

    const startFileAtSendStep = async (
      workflowId: string,
      values: Record<string, string> = { fullName: 'Ada Lovelace', note: '=1+1' },
    ): Promise<string> => {
      const onboardingId = await startOnboarding(workflowId);

      await submitOk(onboardingId, values);
      await submitOk(onboardingId, {});

      return onboardingId;
    };

    const readFile = async (objectKey: string) => {
      const object = await fileStorage.send(
        new GetObjectCommand({ Bucket: engineBucket, Key: objectKey }),
      );

      return {
        contentType: object.ContentType,
        body: (await object.Body?.transformToString('utf-8')) ?? '',
      };
    };

    const fileKey = (
      customerId: string | null,
      onboardingId: string,
      stepName: string,
      format: 'json' | 'csv',
    ) => `${prefix}/${customerId}/${onboardingId}-${stepName}.${format}`;

    beforeAll(async () => {
      engineBucket = process.env.STORAGE_S3_BUCKET ?? '';
      fileStorage = new S3Client({
        region: 'us-east-1',
        endpoint: process.env.STORAGE_S3_ENDPOINT,
        forcePathStyle: true,
        credentials: {
          accessKeyId: process.env.STORAGE_S3_ACCESS_KEY_ID ?? '',
          secretAccessKey: process.env.STORAGE_S3_SECRET_ACCESS_KEY ?? '',
        },
      });
      expect(engineBucket).not.toBe('');

      await query('DELETE FROM connectors WHERE id = $1', [FILE_CONNECTOR_ID]);
      await setFileSettings({ bucket: engineBucket, prefix });
    });

    afterAll(async () => {
      if (fileStorage === undefined) {
        return;
      }

      const listed = await fileStorage.send(
        new ListObjectsV2Command({ Bucket: engineBucket, Prefix: `${prefix}/` }),
      );

      for (const object of listed.Contents ?? []) {
        await fileStorage.send(new DeleteObjectCommand({ Bucket: engineBucket, Key: object.Key }));
      }

      fileStorage.destroy();
      await query('DELETE FROM connectors WHERE id = $1', [FILE_CONNECTOR_ID]);
    });

    it('writes a JSON file and a CSV file, and records one delivery for each step', async () => {
      const onboardingId = await startFileAtSendStep(FILE_WORKFLOW_ID);

      await submitOk(onboardingId, {});
      await submitOk(onboardingId, {});

      const onboarding = await readOnboarding(onboardingId);
      const externalId = externalIds[externalIds.length - 1];

      expect(onboarding.status).toBe('approved');

      const json = await readFile(
        fileKey(onboarding.customer_id, onboardingId, 'send_json', 'json'),
      );

      expect(json.contentType).toBe('application/json');
      expect(JSON.parse(json.body)).toEqual({
        onboardingId,
        customerId: onboarding.customer_id,
        externalId,
        data: { name: 'Ada Lovelace', note: '=1+1' },
      });

      const csv = await readFile(fileKey(onboarding.customer_id, onboardingId, 'send_csv', 'csv'));

      expect(csv.contentType).toBe('text/csv; charset=utf-8');
      expect(csv.body).toBe(
        'onboardingId,customerId,externalId,name,note\r\n' +
          `${onboardingId},${onboarding.customer_id},${externalId},Ada Lovelace,'=1+1\r\n`,
      );

      expect(await readDeliveries(onboardingId)).toEqual(
        expect.arrayContaining([
          {
            step_name: 'send_json',
            connector_id: FILE_CONNECTOR_ID,
            customer_id: onboarding.customer_id,
          },
          {
            step_name: 'send_csv',
            connector_id: FILE_CONNECTOR_ID,
            customer_id: onboarding.customer_id,
          },
        ]),
      );
      expect(await readDeliveries(onboardingId)).toHaveLength(2);

      const audit = await readAudit(onboardingId, 'customer_data.delivered');

      expect(audit.map((row) => row.metadata)).toEqual([
        expect.objectContaining({ stepName: 'send_json', connectorId: FILE_CONNECTOR_ID }),
        expect.objectContaining({ stepName: 'send_csv', connectorId: FILE_CONNECTOR_ID }),
      ]);
      expect(JSON.stringify(audit)).not.toContain(prefix);
      expect(await readAudit(onboardingId, 'customer_data.delivery_failed')).toHaveLength(0);
      expect(capturedRequests).toHaveLength(0);
    });

    it('answers 502 with reason status and stays on the step when the bucket does not exist', async () => {
      await setFileSettings({ bucket: `e2e-missing-${runTag}`, prefix });

      try {
        const onboardingId = await startFileAtSendStep(FILE_WORKFLOW_ID);
        const response = await submit(onboardingId, {});

        expect(response.status).toBe(502);
        expect(response.body).toMatchObject({ code: 'CUSTOMER_DATA_DELIVERY_FAILED' });
        expect((await readOnboarding(onboardingId)).step).toBe('send_json');
        expect(await readDeliveries(onboardingId)).toEqual([]);
        expect(await readAudit(onboardingId, 'customer_data.delivered')).toHaveLength(0);

        const audit = await waitForAudit(onboardingId, 'customer_data.delivery_failed');

        expect(audit).toHaveLength(1);
        expect(audit[0].metadata).toMatchObject({
          stepName: 'send_json',
          connectorId: FILE_CONNECTOR_ID,
          reason: 'status',
          status: 404,
        });
        expect(JSON.stringify(audit)).not.toContain(`e2e-missing-${runTag}`);
      } finally {
        await setFileSettings({ bucket: engineBucket, prefix });
      }
    });

    it('answers 503 and records no failed delivery for the engine bucket without a prefix', async () => {
      await setFileSettings({ bucket: engineBucket });

      try {
        const onboardingId = await startFileAtSendStep(FILE_WORKFLOW_ID);
        const response = await submit(onboardingId, {});

        expect(response.status).toBe(503);
        expect(response.body).toMatchObject({ code: 'CONNECTOR_NOT_CONFIGURED' });
        expect((await readOnboarding(onboardingId)).step).toBe('send_json');
        expect(await readDeliveries(onboardingId)).toEqual([]);
        expect(await readAudit(onboardingId, 'customer_data.delivery_failed')).toHaveLength(0);
      } finally {
        await setFileSettings({ bucket: engineBucket, prefix });
      }
    });

    it('keeps the delivered file after an essentials send is followed by the finish', async () => {
      const onboardingId = await startFileAtSendStep(FILE_ESSENTIALS_WORKFLOW_ID);

      await submitOk(onboardingId, {});

      const onboarding = await readOnboarding(onboardingId);

      expect(onboarding.status).toBe('approved');
      expect((await readRecord(onboardingId)).dropped_at).not.toBeNull();

      const file = await readFile(fileKey(onboarding.customer_id, onboardingId, 'send', 'json'));

      expect(JSON.parse(file.body)).toMatchObject({
        onboardingId,
        data: { name: 'Ada Lovelace', note: '=1+1' },
      });
      expect(await readDeliveries(onboardingId)).toHaveLength(1);
    });
  });

  describe('kept customer data (conductor_customer_data)', () => {
    const detailsOf = (fullName: string, city: string, note: string) => ({ fullName, city, note });

    /** Runs a workflow whose steps are form, create-customer, send; an existing customer is linked. */
    const runKept = async (
      workflowId: string,
      values: Record<string, string>,
      customerId?: string,
    ): Promise<{ onboardingId: string; customerId: string }> => {
      const onboardingId =
        customerId === undefined
          ? await startOnboarding(workflowId)
          : await startOnboardingForCustomer(workflowId, customerId);

      await submitOk(onboardingId, values);
      await submitOk(onboardingId, {});
      await submitOk(onboardingId, {});

      const onboarding = await readOnboarding(onboardingId);

      expect(onboarding.status).toBe('approved');

      return { onboardingId, customerId: onboarding.customer_id as string };
    };

    const readCustomer = (customerId: string) =>
      getApp().get(DataSource).getRepository(CustomerEntity).findOneByOrFail({ id: customerId });

    it('keeps the mapped keys on the customer, sealed, and they survive the essentials drop', async () => {
      const { onboardingId, customerId } = await runKept(
        KEPT_FIXTURE_ID,
        detailsOf('Ada Lovelace', 'London', 'first note'),
      );
      const customer = await readCustomer(customerId);

      expect(customer.keptData).toEqual({
        name: 'Ada Lovelace',
        city: 'London',
        note: 'first note',
      });
      expect(customer.keptDataUpdatedAt).toEqual(expect.any(Date));

      const record = await readRecord(onboardingId);

      expect(record.context).toEqual({});
      expect(record.dropped_at).not.toBeNull();

      const [raw] = await query<{ sealed: boolean; text: string }>(
        `SELECT kept_data ? '${ENVELOPE_MARKER}' AS sealed, kept_data::text AS text
           FROM customers WHERE id = $1`,
        [customerId],
      );

      expect(raw.sealed).toBe(true);
      expect(raw.text).not.toContain('Ada Lovelace');
      expect(await readDeliveries(onboardingId)).toEqual([
        { step_name: 'keep', connector_id: KEPT_CONNECTOR_ID, customer_id: customerId },
      ]);
      expect(capturedRequests).toHaveLength(0);
    });

    it('updates the same customer on a second onboarding, overwriting changed keys and keeping unmapped ones', async () => {
      const first = await runKept(
        KEPT_FIXTURE_ID,
        detailsOf('Ada Lovelace', 'London', 'first note'),
      );
      const firstExternalId = externalIds[externalIds.length - 1];
      const firstWrite = (await readCustomer(first.customerId)).keptDataUpdatedAt as Date;

      const second = await runKept(
        KEPT_FIXTURE_ID,
        detailsOf('Ada King', 'London', 'second note'),
        first.customerId,
      );

      expect(second.customerId).toBe(first.customerId);
      expect(
        await query('SELECT id FROM customers WHERE external_id = $1', [firstExternalId]),
      ).toHaveLength(1);

      const updated = await readCustomer(first.customerId);

      expect(updated.keptData).toEqual({ name: 'Ada King', city: 'London', note: 'second note' });
      expect(updated.keptDataUpdatedAt!.getTime()).toBeGreaterThan(firstWrite.getTime());

      // A workflow mapping only `name` leaves the keys it does not map where they were, even a
      // `note` it collects (its form requires one) but does not map.
      await runKept(
        KEPT_NAME_ONLY_WORKFLOW_ID,
        { fullName: 'Ada Byron', note: 'not mapped' },
        first.customerId,
      );

      expect((await readCustomer(first.customerId)).keptData).toEqual({
        name: 'Ada Byron',
        city: 'London',
        note: 'second note',
      });
    });

    it('keeps both sets of keys when two onboardings of one customer submit their keep at once', async () => {
      const { customerId } = await runKept(
        KEPT_FIXTURE_ID,
        detailsOf('Ada Lovelace', 'London', 'first note'),
      );

      // Both onboardings stop before their keep step, so only the two keeps race.
      const fixtureRun = await startOnboardingForCustomer(KEPT_FIXTURE_ID, customerId);
      const aliasRun = await startOnboardingForCustomer(KEPT_ALIAS_WORKFLOW_ID, customerId);

      await submitOk(fixtureRun, detailsOf('Ada King', 'Paris', 'second note'));
      await submitOk(fixtureRun, {});
      await submitOk(aliasRun, { fullName: 'Countess', note: 'not mapped' });
      await submitOk(aliasRun, {});

      // A third transaction holds the customer row until both keeps wait on a lock, so both are
      // inside their submit at once. `FOR NO KEY UPDATE` lets the delivery insert's foreign-key
      // check through but stops the engine's row lock and its UPDATE. Without the customer's
      // advisory lock and that row lock, each keep would merge into the record it read before the
      // other committed, and the later commit would put back the keys the earlier one changed.
      const dataSource = getApp().get(DataSource);
      const holder = dataSource.createQueryRunner();

      try {
        await holder.connect();
        await holder.startTransaction();
        await holder.query('SELECT id FROM customers WHERE id = $1 FOR NO KEY UPDATE', [
          customerId,
        ]);

        const keeps = Promise.all([submit(fixtureRun, {}), submit(aliasRun, {})]);

        await waitUntil(async () => {
          const [waiting] = await query<{ count: number }>(
            `SELECT count(*)::int AS count FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            [],
          );

          return waiting.count >= 2;
        }, 'both keeps to wait on a lock');
        await holder.commitTransaction();

        for (const response of await keeps) {
          expect([200, 201]).toContain(response.status);
        }
      } finally {
        if (holder.isTransactionActive) {
          await holder.rollbackTransaction();
        }

        await holder.release();
      }

      expect((await readOnboarding(fixtureRun)).status).toBe('approved');
      expect((await readOnboarding(aliasRun)).status).toBe('approved');
      expect((await readCustomer(customerId)).keptData).toEqual({
        name: 'Ada King',
        city: 'Paris',
        note: 'second note',
        alias: 'Countess',
      });
    });

    it('keeps the data when the primary HTTP connector fails and the Conductor is its fallback', async () => {
      behaviour = 'unavailable';

      const { onboardingId, customerId } = await runKept(KEPT_FALLBACK_WORKFLOW_ID, {
        fullName: 'Ada Lovelace',
      });

      expect(capturedRequests.length).toBeGreaterThan(0);
      expect((await readCustomer(customerId)).keptData).toEqual({ name: 'Ada Lovelace' });
      expect(await readDeliveries(onboardingId)).toEqual([
        { step_name: 'send', connector_id: KEPT_CONNECTOR_ID, customer_id: customerId },
      ]);
    });
  });
});
