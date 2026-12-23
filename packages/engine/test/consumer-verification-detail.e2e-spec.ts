import { randomUUID } from 'node:crypto';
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
import {
  FAKE_SUMSUB_APPLICANT_ID,
  FAKE_SUMSUB_DOCUMENT_NUMBER,
  FAKE_SUMSUB_IMAGE_BYTES,
  FAKE_SUMSUB_IMAGE_ID,
  FAKE_SUMSUB_LAST_NAME,
  FAKE_SUMSUB_SCREENING_HIT_NAME,
  startFakeSumsubServer,
  type FakeSumsubServer,
} from './fake-sumsub.support';

const CONNECTOR_ID = 'sumsub_kyc';
const BASE_WORKFLOW_KEY = 'base';
const BASE_WORKFLOW_VERSION = 1;
const BASE_CURRENT_STEP = 'accept_terms';
const DETAIL_READ_ACTION = 'onboarding.verification_detail_read';
const IMAGE_READ_ACTION = 'onboarding.verification_image_read';
const FIXTURE_VALUES = [
  FAKE_SUMSUB_LAST_NAME,
  FAKE_SUMSUB_DOCUMENT_NUMBER,
  FAKE_SUMSUB_SCREENING_HIT_NAME,
];

type Reader = (key?: string) => request.Test;

/**
 * Reading the provider's verification detail with an organization API key, end to end: onboardings
 * are seeded with a provider reference, the detail is read live from a local fake Sumsub server,
 * and the database is searched for any stored copy of it. The audit rows are read back through the
 * entity, so the transformer decrypts `metadata` (ADR 0068).
 */
describe('Consumer verification detail behind an organization API key (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let sumsub: FakeSumsubServer;
  let operatorA: Operator;
  let operatorB: Operator;
  let superadmin: Operator;
  let keyA: ConsumerApiKey;
  let keyB: ConsumerApiKey;
  let withReference: string;
  let withoutReference: string;

  const createdOnboardingIds = new Set<string>();

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());

  const withKey = (test: request.Test, key?: string): request.Test =>
    key === undefined ? test : test.set(CONSUMER_API_KEY_HEADER, key);

  const readDetail =
    (onboardingId: string): Reader =>
    (key) =>
      withKey(http().get(`/v1/onboardings/${onboardingId}/verification-detail`), key);

  const readImage =
    (onboardingId: string, imageId: string): Reader =>
    (key) =>
      withKey(
        http().get(`/v1/onboardings/${onboardingId}/verification-detail/images/${imageId}`),
        key,
      );

  /** A parked onboarding of the operator's organization, seeded directly: no provider submit runs. */
  const seedOnboarding = async (
    operator: Operator,
    verificationReference: Record<string, string> | null,
  ): Promise<string> => {
    const onboardingId = randomUUID();

    await getApp()
      .get(DataSource)
      .query(
        `INSERT INTO onboardings (
          id, organization_id, workflow_version_id, status, current_step, context, verification_reference
        ) VALUES (
          $1, $2,
          (SELECT wv.workflow_version_id FROM workflow_versions wv
             JOIN workflows w ON w.workflow_id = wv.workflow_id
            WHERE w.key = $3 AND wv.version = $4),
          'awaiting_user', $5, '{}'::jsonb, $6::jsonb
        )`,
        [
          onboardingId,
          operator.organizationId,
          BASE_WORKFLOW_KEY,
          BASE_WORKFLOW_VERSION,
          BASE_CURRENT_STEP,
          verificationReference === null ? null : JSON.stringify(verificationReference),
        ],
      );
    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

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
    sumsub = await startFakeSumsubServer({ host: '127.0.0.1', port: 0 });

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    // Read once by `SumsubClient`'s constructor, so it is set before `AppModule` is imported.
    process.env.SUMSUB_BASE_URL = sumsub.url;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);

    superadmin = await createOperator(getApp(), { platformRole: 'superadmin', twoFactor: true });
    operatorA = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    operatorB = await createOperator(getApp(), { organizationRole: 'admin', twoFactor: true });
    keyA = await createConsumerApiKey(getApp(), operatorA);
    keyB = await createConsumerApiKey(getApp(), operatorB);

    await http()
      .put(`/v1/admin/connectors/${CONNECTOR_ID}`)
      .set('Cookie', superadmin.cookie)
      .send({
        settings: {
          appToken: 'e2e-app-token',
          secretKey: 'e2e-secret-key',
          callbackSigningSecret: 'e2e-callback-secret',
        },
      })
      .expect(200);

    withReference = await seedOnboarding(operatorA, {
      connectorId: CONNECTOR_ID,
      providerReference: FAKE_SUMSUB_APPLICANT_ID,
    });
    withoutReference = await seedOnboarding(operatorA, null);
  }, 90000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        await dataSource.query('DELETE FROM audit_log WHERE resource_id = ANY($1::text[])', [ids]);
        await dataSource.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      await dataSource.query('DELETE FROM connectors WHERE id = $1', [CONNECTOR_ID]);
      await deleteConsumerApiKeys(getApp());
      await deleteOperators(app);
    }

    await app?.close();
    await sumsub?.close();
  });

  afterEach(() => {
    sumsub.setDown(false);
  });

  it("reads the applicant, images and screening hits in the provider's own form (AC1, AC7)", async () => {
    sumsub.requests.length = 0;

    const response = await readDetail(withReference)(keyA.key).expect(200);

    expect(response.body).toMatchObject({
      connectorId: CONNECTOR_ID,
      readAt: expect.any(String),
      applicant: {
        id: FAKE_SUMSUB_APPLICANT_ID,
        info: {
          firstName: 'Zofia',
          lastName: FAKE_SUMSUB_LAST_NAME,
          dob: '1990-04-12',
          idDocs: [{ idDocType: 'PASSPORT', number: FAKE_SUMSUB_DOCUMENT_NUMBER }],
        },
      },
      images: [
        {
          id: FAKE_SUMSUB_IMAGE_ID,
          idDocDef: { idDocType: 'PASSPORT' },
          fileMetadata: { fileType: 'png' },
        },
      ],
      screeningHits: [{ name: FAKE_SUMSUB_SCREENING_HIT_NAME, listType: 'PEP' }],
    });
    expect(sumsub.requests).toEqual(
      expect.arrayContaining([
        `GET /resources/applicants/${FAKE_SUMSUB_APPLICANT_ID}/one`,
        `GET /resources/applicants/${FAKE_SUMSUB_APPLICANT_ID}/metadata/resources`,
        `GET /resources/api/applicants/${FAKE_SUMSUB_APPLICANT_ID}/amlCase`,
      ]),
    );
  });

  it('streams an image as its bytes, never cached, as an attachment (AC1)', async () => {
    const response = await readImage(
      withReference,
      FAKE_SUMSUB_IMAGE_ID,
    )(keyA.key)
      .responseType('blob')
      .expect(200);

    expect(Buffer.from(response.body as Buffer).equals(FAKE_SUMSUB_IMAGE_BYTES)).toBe(true);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toMatch(/^attachment/);
  });

  it('stores no part of the detail in any onboarding column or audit row (AC3)', async () => {
    await readDetail(withReference)(keyA.key).expect(200);
    await readImage(withReference, FAKE_SUMSUB_IMAGE_ID)(keyA.key).expect(200);

    const dataSource = getApp().get(DataSource);
    const onboardingRows = await dataSource.query('SELECT o::text AS row FROM onboardings o');
    const auditRows = await dataSource
      .getRepository(AuditLogEntity)
      .find({ where: { resourceId: withReference } });
    const stored = JSON.stringify([
      onboardingRows.map((row: { row: string }) => row.row),
      auditRows.map((row) => [row.metadata, row.before, row.after]),
    ]);

    for (const value of FIXTURE_VALUES) {
      expect(stored).not.toContain(value);
    }
  });

  it('answers SUMSUB_UNAVAILABLE when the provider is down, with no earlier copy (AC4)', async () => {
    await readDetail(withReference)(keyA.key).expect(200);

    await request(sumsub.url).post('/__fake/down').expect(200);

    for (const reader of [
      readDetail(withReference),
      readImage(withReference, FAKE_SUMSUB_IMAGE_ID),
    ]) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await reader(keyA.key);

        expect(response.status).toBe(500);
        expect(response.body.code).toBe('SUMSUB_UNAVAILABLE');
        expect(JSON.stringify(response.body)).not.toContain(FAKE_SUMSUB_LAST_NAME);
      }
    }

    await request(sumsub.url).post('/__fake/up').expect(200);
    await readDetail(withReference)(keyA.key).expect(200);
  });

  it("answers another organization's onboarding exactly as an unknown one (AC5)", async () => {
    const foreign = await readDetail(withReference)(keyB.key).expect(404);
    const unknown = await readDetail(randomUUID())(keyB.key).expect(404);

    expect(foreign.body).toEqual(unknown.body);
    expect(foreign.body.code).toBe('ONBOARDING_NOT_FOUND');

    const foreignImage = await readImage(withReference, FAKE_SUMSUB_IMAGE_ID)(keyB.key).expect(404);

    expect(foreignImage.body.code).toBe('VERIFICATION_IMAGE_NOT_FOUND');
  });

  it('refuses both routes without a key, with an unknown key and with a revoked key (AC5)', async () => {
    const revoked = await createConsumerApiKey(getApp(), operatorA);

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', operatorA.cookie)
      .send({ keyId: revoked.id, configId: 'organization' })
      .expect(200);

    for (const reader of [
      readDetail(withReference),
      readImage(withReference, FAKE_SUMSUB_IMAGE_ID),
    ]) {
      for (const key of [undefined, 'osk_unknown', revoked.key]) {
        expectApiKeyRequired(await reader(key));
      }
    }
  });

  it("audits each read under the key's label with none of the detail, and a refusal writes no row (AC6)", async () => {
    const onboardingId = await seedOnboarding(operatorA, {
      connectorId: CONNECTOR_ID,
      providerReference: FAKE_SUMSUB_APPLICANT_ID,
    });

    await readDetail(onboardingId)(keyA.key).expect(200);
    await readImage(onboardingId, FAKE_SUMSUB_IMAGE_ID)(keyA.key).expect(200);

    // Refused calls: another organization's key, an unknown key and a malformed image id.
    await readDetail(onboardingId)(keyB.key).expect(404);
    await readImage(onboardingId, FAKE_SUMSUB_IMAGE_ID)(keyB.key).expect(404);
    await readDetail(onboardingId)('osk_unknown').expect(401);
    await readImage(onboardingId, 'not a valid id')(keyA.key).expect(404);

    const detailRows = await readAudit(onboardingId, DETAIL_READ_ACTION);
    const imageRows = await readAudit(onboardingId, IMAGE_READ_ACTION);

    expect(detailRows).toHaveLength(1);
    expect(imageRows).toHaveLength(1);

    for (const row of [...detailRows, ...imageRows]) {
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

      for (const value of FIXTURE_VALUES) {
        expect(serialized).not.toContain(value);
      }
    }

    expect(imageRows[0].metadata).toMatchObject({ imageId: FAKE_SUMSUB_IMAGE_ID });
  });

  it('answers VERIFICATION_DETAIL_NOT_FOUND for an onboarding without a provider reference', async () => {
    const response = await readDetail(withoutReference)(keyA.key).expect(404);

    expect(response.body.code).toBe('VERIFICATION_DETAIL_NOT_FOUND');
    expect(await readAudit(withoutReference, DETAIL_READ_ACTION)).toHaveLength(0);
  });

  it('answers VERIFICATION_IMAGE_NOT_FOUND for an image the provider does not hold', async () => {
    const response = await readImage(withReference, 'unknown_image')(keyA.key).expect(404);

    expect(response.body.code).toBe('VERIFICATION_IMAGE_NOT_FOUND');
  });
});
