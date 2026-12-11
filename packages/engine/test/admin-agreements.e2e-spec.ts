import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { exceptionFactory } from '../src/validation/validation-exception.factory';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import { startE2eServer } from './e2e-server';

/** One prefix for every family and workflow this suite seeds, so a single sweep removes them. */
const PREFIX = `adm-agr-e2e-${randomUUID().slice(0, 8)}`;
const TERMS_KEY = `${PREFIX}-terms`;
const NOTICE_KEY = `${PREFIX}-notice`;
const IDLE_KEY = `${PREFIX}-idle`;
const MISSING_KEY = `${PREFIX}-missing`;
const DECLARING_ID = `${PREFIX}-declaring`;
const RETIRED_ID = `${PREFIX}-retired`;
const PLAIN_ID = `${PREFIX}-plain`;

const NOT_FOUND = { code: 'AGREEMENT_FAMILY_NOT_FOUND', message: 'AGREEMENT_FAMILY_NOT_FOUND' };

/** A valid document whose entry step collects acceptance of `agreementKey`, when one is given. */
const workflowDocument = (id: string, version: number, agreementKey?: string) => ({
  id,
  version,
  name: `${id} name`,
  initial: 'collect_email',
  ...(agreementKey === undefined
    ? {}
    : { agreements: [{ key: agreementKey, step: 'collect_email', acceptedWhen: 'accepted' }] }),
  steps: [
    {
      name: 'collect_email',
      type: 'form',
      config: {
        fields: {
          email: { type: 'text', required: true, validation: { format: 'email' } },
          accepted: { type: 'boolean', required: true },
        },
      },
      edges: { success: 'approved' },
    },
    { name: 'approved', type: 'terminal', config: { outcome: 'approved' } },
  ],
});

describe('Admin agreements (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let usersDir: string;
  let operator: Operator;
  const publishedIds: string[] = [];

  const http = () => request(app.getHttpServer());
  const authed = (req: request.Test): request.Test => req.set('Cookie', operator.cookie);

  const publishAgreement = async (key: string, type: string): Promise<void> => {
    const response = await authed(http().post('/v1/admin/agreements'))
      .send({ key, type })
      .expect(201);
    publishedIds.push(response.body.id);
  };

  const writeWorkflow = (id: string, version: number, agreementKey?: string): void => {
    writeFileSync(
      path.join(usersDir, `${id}-${version}.workflow.json`),
      JSON.stringify(workflowDocument(id, version, agreementKey)),
    );
  };

  const setStoredStatus = async (
    workflowId: string,
    version: number,
    status: string,
  ): Promise<void> => {
    await dataSource.query(
      `UPDATE workflow_versions wv
          SET status = $1
         FROM workflows w
        WHERE w.workflow_id = wv.workflow_id AND w.key = $2 AND wv.version = $3`,
      [status, workflowId, version],
    );
  };

  const purge = async (): Promise<void> => {
    await dataSource.query('DELETE FROM workflows WHERE key LIKE $1', [`${PREFIX}%`]);

    if (publishedIds.length > 0) {
      await dataSource.query(
        'DELETE FROM audit_log WHERE resource_type = $1 AND resource_id = ANY($2::text[])',
        ['agreement', publishedIds],
      );
    }

    await dataSource.query('DELETE FROM agreements WHERE key LIKE $1', [`${PREFIX}%`]);
  };

  beforeAll(async () => {
    usersDir = mkdtempSync(path.join(tmpdir(), 'engine-admin-agreements-'));

    writeWorkflow(DECLARING_ID, 1, TERMS_KEY);
    writeWorkflow(DECLARING_ID, 2, TERMS_KEY);
    writeWorkflow(RETIRED_ID, 1, NOTICE_KEY);
    writeWorkflow(PLAIN_ID, 1);

    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = usersDir;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>(undefined, {
      bodyParser: false,
    });
    app.useBodyParser('json', { strict: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, exceptionFactory }));
    await startE2eServer(app);
    dataSource = app.get(DataSource);

    operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });

    await publishAgreement(TERMS_KEY, 'terms_and_conditions');
    await publishAgreement(TERMS_KEY, 'terms_and_conditions');
    await publishAgreement(NOTICE_KEY, 'privacy_notice');
    await publishAgreement(IDLE_KEY, 'terms_and_conditions');

    await setStoredStatus(DECLARING_ID, 2, 'draft');
    await setStoredStatus(RETIRED_ID, 1, 'retired');
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await purge();
      await deleteOperators(app);
    }

    await app?.close();
    rmSync(usersDir, { recursive: true, force: true });
    delete process.env.WORKFLOWS_USERS_DIR;
  });

  describe('GET /v1/admin/agreements', () => {
    const list = (query: Record<string, string | number>) =>
      authed(http().get('/v1/admin/agreements')).query(query);

    it('lists the families with their counts, ordered by key', async () => {
      const response = await list({ search: PREFIX }).expect(200);

      expect(response.body.meta.pagination).toEqual({
        page: 1,
        limit: 20,
        total: 3,
        totalPages: 1,
      });
      expect(response.body.items).toEqual([
        {
          key: IDLE_KEY,
          type: 'terms_and_conditions',
          currentVersion: 1,
          versionCount: 1,
          usedByCount: 0,
          lastPublishedAt: expect.any(String),
        },
        {
          key: NOTICE_KEY,
          type: 'privacy_notice',
          currentVersion: 1,
          versionCount: 1,
          usedByCount: 0,
          lastPublishedAt: expect.any(String),
        },
        {
          key: TERMS_KEY,
          type: 'terms_and_conditions',
          currentVersion: 2,
          versionCount: 2,
          usedByCount: 1,
          lastPublishedAt: expect.any(String),
        },
      ]);
    });

    it('filters by type', async () => {
      const response = await list({ search: PREFIX, type: 'privacy_notice' }).expect(200);

      expect(response.body.items.map((item: { key: string }) => item.key)).toEqual([NOTICE_KEY]);
    });

    it('searches case-insensitively by key', async () => {
      const response = await list({ search: TERMS_KEY.toUpperCase() }).expect(200);

      expect(response.body.items.map((item: { key: string }) => item.key)).toEqual([TERMS_KEY]);
    });

    it('paginates', async () => {
      const response = await list({ search: PREFIX, page: 2, limit: 2 }).expect(200);

      expect(response.body.meta.pagination).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
      expect(response.body.items.map((item: { key: string }) => item.key)).toEqual([TERMS_KEY]);
    });

    it('answers 400 for an unknown type', async () => {
      await list({ type: 'not-a-type' }).expect(400);
    });

    it('answers 401 without a session', async () => {
      await http().get('/v1/admin/agreements').expect(401);
    });
  });

  describe('GET /v1/admin/agreements/:key/versions', () => {
    it('lists the versions newest first with the current one marked', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${TERMS_KEY}/versions`),
      ).expect(200);

      expect(response.body.items).toEqual([
        expect.objectContaining({ key: TERMS_KEY, version: 2, current: true }),
        expect.objectContaining({ key: TERMS_KEY, version: 1, current: false }),
      ]);
      expect(response.body.meta.pagination.total).toBe(2);
    });

    it('paginates', async () => {
      const response = await authed(http().get(`/v1/admin/agreements/${TERMS_KEY}/versions`))
        .query({ page: 2, limit: 1 })
        .expect(200);

      expect(response.body.items).toEqual([
        expect.objectContaining({ version: 1, current: false }),
      ]);
    });

    it('answers 404 AGREEMENT_FAMILY_NOT_FOUND for an unknown key', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${MISSING_KEY}/versions`),
      ).expect(404);

      expect(response.body).toEqual(expect.objectContaining(NOT_FOUND));
    });

    it('answers 400 for a malformed key', async () => {
      await authed(http().get('/v1/admin/agreements/Not_A_Key/versions')).expect(400);
    });

    it('answers 401 without a session', async () => {
      await http().get(`/v1/admin/agreements/${TERMS_KEY}/versions`).expect(401);
    });
  });

  describe('GET /v1/admin/agreements/:key/workflows', () => {
    it('lists the workflow with every non-retired revision that declares the key', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${TERMS_KEY}/workflows`),
      ).expect(200);

      expect(response.body.items).toEqual([
        {
          workflowId: DECLARING_ID,
          name: `${DECLARING_ID} name`,
          revisions: [
            { version: 1, status: 'published', step: 'collect_email' },
            { version: 2, status: 'draft', step: 'collect_email' },
          ],
        },
      ]);
      expect(response.body.meta.pagination.total).toBe(1);
    });

    it('leaves out a workflow whose only declaring revision is retired', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${NOTICE_KEY}/workflows`),
      ).expect(200);

      expect(response.body.items).toEqual([]);
      expect(response.body.meta.pagination.total).toBe(0);
    });

    it('answers an empty page for a family nobody declares', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${IDLE_KEY}/workflows`),
      ).expect(200);

      expect(response.body.items).toEqual([]);
    });

    it('answers 404 AGREEMENT_FAMILY_NOT_FOUND for an unknown key', async () => {
      const response = await authed(
        http().get(`/v1/admin/agreements/${MISSING_KEY}/workflows`),
      ).expect(404);

      expect(response.body).toEqual(expect.objectContaining(NOT_FOUND));
    });

    it('answers 400 for a malformed key', async () => {
      await authed(http().get('/v1/admin/agreements/Not_A_Key/workflows')).expect(400);
    });

    it('answers 401 without a session', async () => {
      await http().get(`/v1/admin/agreements/${TERMS_KEY}/workflows`).expect(401);
    });
  });

  describe('POST /v1/admin/agreements with expectedVersion', () => {
    const publish = (body: Record<string, unknown>) =>
      authed(http().post('/v1/admin/agreements')).send(body);

    const publishOk = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const response = await publish(body).expect(201);
      publishedIds.push(response.body.id);

      return response.body;
    };

    it('walks a family through 1, a stale 1 and 2', async () => {
      const key = `${PREFIX}-expected`;

      expect(await publishOk({ key, type: 'terms_and_conditions', expectedVersion: 1 })).toEqual(
        expect.objectContaining({ key, version: 1 }),
      );

      const stale = await publish({ key, type: 'terms_and_conditions', expectedVersion: 1 }).expect(
        409,
      );

      expect(stale.body).toEqual(
        expect.objectContaining({
          code: 'AGREEMENT_VERSION_MISMATCH',
          key,
          expectedVersion: 1,
          currentVersion: 1,
        }),
      );

      expect(await publishOk({ key, type: 'terms_and_conditions', expectedVersion: 2 })).toEqual(
        expect.objectContaining({ key, version: 2 }),
      );
    });

    it('reports the mismatch, not the type mismatch, for a taken key with another type', async () => {
      const key = `${PREFIX}-expected-type`;

      await publishOk({ key, type: 'terms_and_conditions' });

      const response = await publish({ key, type: 'privacy_notice', expectedVersion: 1 }).expect(
        409,
      );

      expect(response.body).toEqual(
        expect.objectContaining({ code: 'AGREEMENT_VERSION_MISMATCH', currentVersion: 1 }),
      );
    });

    it('lets exactly one of several concurrent publishes of the same version through', async () => {
      const key = `${PREFIX}-expected-race`;
      const racers = 5;

      await publishOk({ key, type: 'terms_and_conditions', expectedVersion: 1 });

      const responses = await Promise.all(
        Array.from({ length: racers }, () =>
          publish({ key, type: 'terms_and_conditions', expectedVersion: 2 }),
        ),
      );
      const created = responses.filter((response) => response.status === 201);
      const refused = responses.filter((response) => response.status === 409);

      publishedIds.push(...created.map((response) => response.body.id));

      expect(created).toHaveLength(1);
      expect(created[0].body).toEqual(expect.objectContaining({ key, version: 2 }));
      expect(refused).toHaveLength(racers - 1);
      for (const response of refused) {
        expect(['AGREEMENT_VERSION_MISMATCH', 'AGREEMENT_VERSION_CONFLICT']).toContain(
          response.body.code,
        );
      }

      const stored = await dataSource.query<{ version: number; current: boolean }[]>(
        `SELECT v.version, v.agreement_version_id = a.current_version_id AS current
           FROM agreement_versions v
           JOIN agreements a ON a.id = v.agreement_id
          WHERE a.key = $1
          ORDER BY v.version`,
        [key],
      );

      expect(stored).toEqual([
        { version: 1, current: false },
        { version: 2, current: true },
      ]);
    });

    it('answers 400 for an expectedVersion below 1', async () => {
      await publish({
        key: `${PREFIX}-expected-zero`,
        type: 'terms_and_conditions',
        expectedVersion: 0,
      }).expect(400);
    });
  });
});
