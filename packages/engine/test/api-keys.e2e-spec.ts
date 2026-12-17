import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { DataSource, In, MoreThanOrEqual } from 'typeorm';
import { startE2eServer } from './e2e-server';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import { CONSUMER_API_KEY_HEADER } from './consumer-api-key.support';

process.env.NODE_ENV = 'test';
process.env.MODE = 'api-only';
process.env.PORT = '3006';
process.env.DATABASE_URL =
  'postgres://orchestrator:orchestrator_pass@localhost:5432/orchestrator?sslmode=disable';
process.env.REDIS_URL = 'redis://127.0.0.1:6379/0';
process.env.STORAGE_DRIVER = 's3';
process.env.STORAGE_S3_BUCKET = 'orchestrator-files';
process.env.STORAGE_S3_REGION = 'us-east-1';
process.env.STORAGE_S3_ENDPOINT = 'http://127.0.0.1:3900';
process.env.STORAGE_S3_FORCE_PATH_STYLE = 'true';
process.env.STORAGE_S3_ACCESS_KEY_ID = 'onboardingdev';
process.env.STORAGE_S3_SECRET_ACCESS_KEY = 'onboardingdevsecret0123456789';
process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
process.env.ADMIN_AUTH_ENABLED = 'true';

import { AppModule } from '../src/app.module';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { BETTER_AUTH, BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import type { BetterAuthInstance } from '../src/auth/better-auth/load-better-auth';

const API_KEY_ACTIONS = [
  'auth.api_key_created',
  'auth.api_key_updated',
  'auth.api_key_revoked',
  'auth.permission_missing',
];

type CreatedKey = { id: string; key: string; name: string; start: string };

/** `verifyApiKey` is server-only, so it is not in the base instance type. */
type VerifyApi = {
  verifyApiKey(input: {
    body: { key: string; configId: string };
  }): Promise<{ valid: boolean; error: unknown }>;
};

type AuditRow = {
  action: string;
  actor_type: string;
  actor_id: string;
  resource_type: string;
  resource_id: string;
  metadata: Record<string, unknown>;
};

/**
 * The organisation's API keys end to end: the plugin's HTTP routes behind the real role check,
 * the stored row, `verifyApiKey` and the audit log. Requires the local stack (`pnpm stack:up`).
 */
describe('Organisation API keys (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let pool: Pool;
  let startedAt: Date;
  let suiteStartedAt: Date;

  const http = () => request(app.getHttpServer());

  const adminOperator = (): Promise<Operator> =>
    createOperator(app, { organizationRole: 'admin', twoFactor: true });

  const managerOperator = (): Promise<Operator> =>
    createOperator(app, { organizationRole: 'manager', twoFactor: true });

  async function createKey(operator: Operator, name: string): Promise<CreatedKey> {
    const response = await http()
      .post('/v1/auth/api-key/create')
      .set('Cookie', operator.cookie)
      .send({ organizationId: operator.organizationId, configId: 'organization', name })
      .expect(200);

    return response.body as CreatedKey;
  }

  const verify = (key: string) =>
    (app.get<BetterAuthInstance>(BETTER_AUTH).api as unknown as VerifyApi).verifyApiKey({
      body: { key, configId: 'organization' },
    });

  /**
   * The audit write is fire-and-forget, so a row can land after the next test has started; scoping
   * to this test's operators keeps a straggler from an earlier test out of the count. Rows are read
   * through the entity: `metadata` is encrypted at rest (ADR 0068), so SQL cannot see its contents.
   */
  async function waitForRows(
    expectedCount: number,
    actorIds: string[],
    timeoutMs = 5000,
  ): Promise<AuditRow[]> {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const entities = await dataSource.getRepository(AuditLogEntity).find({
        where: {
          action: In(API_KEY_ACTIONS),
          occurredAt: MoreThanOrEqual(startedAt),
          actorId: In(actorIds),
        },
        order: { occurredAt: 'ASC', id: 'ASC' },
      });
      const rows: AuditRow[] = entities.map((row) => ({
        action: row.action,
        actor_type: row.actorType,
        actor_id: row.actorId,
        resource_type: row.resourceType,
        resource_id: row.resourceId,
        metadata: row.metadata,
      }));

      if (rows.length >= expectedCount || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  beforeAll(async () => {
    suiteStartedAt = new Date(Date.now() - 1);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await startE2eServer(app);
    dataSource = app.get(DataSource);
    pool = app.get<Pool>(BETTER_AUTH_POOL);
  }, 60000);

  afterAll(async () => {
    // Deleting the organisations cascades to their keys; the audit rows are swept by the suite's window.
    await deleteOperators(app);
    if (dataSource?.isInitialized && suiteStartedAt) {
      await dataSource.query(`DELETE FROM audit_log WHERE action = ANY($1) AND occurred_at >= $2`, [
        API_KEY_ACTIONS,
        suiteStartedAt,
      ]);
    }

    await app?.close();
  });

  beforeEach(() => {
    // Step back a millisecond so the window reliably includes rows written immediately after.
    startedAt = new Date(Date.now() - 1);
  });

  it('shows the key value once: the create response has it, the list has only the start', async () => {
    const admin = await adminOperator();

    const created = await createKey(admin, 'Production');

    expect(created.key.startsWith('osk_')).toBe(true);
    expect(created.name).toBe('Production');

    const list = await http()
      .get('/v1/auth/api-key/list')
      .query({ organizationId: admin.organizationId, configId: 'organization' })
      .set('Cookie', admin.cookie)
      .expect(200);

    const keys = (list.body.apiKeys ?? list.body) as Array<Record<string, unknown>>;
    expect(keys.map((key) => key.id)).toContain(created.id);
    keys.forEach((key) => expect(key).not.toHaveProperty('key'));
    expect(JSON.stringify(list.body)).not.toContain(created.key);
    expect(created.key.startsWith(created.start)).toBe(true);
  });

  it('accepts a 64-character label and lists it unchanged', async () => {
    const admin = await adminOperator();
    const label = 'a'.repeat(64);

    const created = await createKey(admin, label);

    expect(created.name).toBe(label);

    const list = await http()
      .get('/v1/auth/api-key/list')
      .query({ organizationId: admin.organizationId, configId: 'organization' })
      .set('Cookie', admin.cookie)
      .expect(200);

    const keys = (list.body.apiKeys ?? list.body) as Array<{ id: string; name: string }>;
    expect(keys.find((key) => key.id === created.id)?.name).toBe(label);
  });

  it('stores a hash, not the key value, and never lets the key act as a session', async () => {
    const admin = await adminOperator();
    const created = await createKey(admin, 'Hashed');

    const { rows } = await pool.query('SELECT * FROM auth."apikey" WHERE "id" = $1', [created.id]);

    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(created.key);
    expect(rows[0].rateLimitEnabled).toBe(false);

    // Key sessions are off: a key is not an operator and must not reach the admin API.
    await http().get('/v1/admin/session').set(CONSUMER_API_KEY_HEADER, created.key).expect(401);
  });

  it('revokes one key immediately and leaves the others verifying', async () => {
    const admin = await adminOperator();
    const first = await createKey(admin, 'First');
    const second = await createKey(admin, 'Second');

    expect((await verify(first.key)).valid).toBe(true);
    expect((await verify(second.key)).valid).toBe(true);

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', admin.cookie)
      .send({ keyId: first.id, configId: 'organization' })
      .expect(200);

    expect((await verify(first.key)).valid).toBe(false);
    expect((await verify(second.key)).valid).toBe(true);
  });

  it('disables a key through update and audits it with enabled: false', async () => {
    const admin = await adminOperator();
    const created = await createKey(admin, 'To disable');

    expect((await verify(created.key)).valid).toBe(true);

    await http()
      .post('/v1/auth/api-key/update')
      .set('Cookie', admin.cookie)
      .send({ keyId: created.id, configId: 'organization', enabled: false })
      .expect(200);

    expect((await verify(created.key)).valid).toBe(false);

    const rows = await waitForRows(2, [admin.userId]);
    const updated = rows.find(
      (row) => row.action === 'auth.api_key_updated' && row.resource_id === created.id,
    );

    expect(updated?.metadata.enabled).toBe(false);
  });

  it('refuses a manager of the same organisation on list, create, update and delete', async () => {
    const admin = await adminOperator();
    const manager = await managerOperator();
    const adminKey = await createKey(admin, 'Admin only');
    // `createOperator` gives every operator an organisation of its own; the manager joins the
    // admin's, so the refusals below come from the role check and not from a missing membership.
    await pool.query(
      'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
      [randomUUID(), admin.organizationId, manager.userId, 'manager'],
    );

    const list = await http()
      .get('/v1/auth/api-key/list')
      .query({ organizationId: admin.organizationId, configId: 'organization' })
      .set('Cookie', manager.cookie)
      .expect(403);

    const create = await http()
      .post('/v1/auth/api-key/create')
      .set('Cookie', manager.cookie)
      .send({ organizationId: admin.organizationId, configId: 'organization', name: 'Nope' })
      .expect(403);

    const update = await http()
      .post('/v1/auth/api-key/update')
      .set('Cookie', manager.cookie)
      .send({ keyId: adminKey.id, configId: 'organization', enabled: false })
      .expect(403);

    const remove = await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', manager.cookie)
      .send({ keyId: adminKey.id, configId: 'organization' })
      .expect(403);

    for (const response of [list, create, update, remove]) {
      expect(response.body.code).toBe('INSUFFICIENT_API_KEY_PERMISSIONS');
    }
    // The refused update and delete changed nothing: the key still verifies.
    expect((await verify(adminKey.key)).valid).toBe(true);
  });

  it("refuses an admin of another organisation this organisation's keys", async () => {
    const owner = await adminOperator();
    const outsider = await adminOperator();
    const ownerKey = await createKey(owner, 'Not yours');

    const list = await http()
      .get('/v1/auth/api-key/list')
      .query({ organizationId: owner.organizationId, configId: 'organization' })
      .set('Cookie', outsider.cookie)
      .expect(403);

    const get = await http()
      .get('/v1/auth/api-key/get')
      .query({ id: ownerKey.id, configId: 'organization' })
      .set('Cookie', outsider.cookie)
      .expect(403);

    const remove = await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', outsider.cookie)
      .send({ keyId: ownerKey.id, configId: 'organization' })
      .expect(403);

    for (const response of [list, get, remove]) {
      expect(response.body.code).toBe('USER_NOT_MEMBER_OF_ORGANIZATION');
    }
    expect((await verify(ownerKey.key)).valid).toBe(true);
  });

  it('audits creation and revocation with the operator and key id, and refusals, never the key value', async () => {
    const admin = await adminOperator();
    const manager = await managerOperator();
    const created = await createKey(admin, 'Audited');

    await http()
      .post('/v1/auth/api-key/delete')
      .set('Cookie', admin.cookie)
      .send({ keyId: created.id, configId: 'organization' })
      .expect(200);

    await http()
      .post('/v1/auth/api-key/create')
      .set('Cookie', manager.cookie)
      .send({ organizationId: manager.organizationId, configId: 'organization', name: 'Refused' })
      .expect(403);

    // A read's success writes no row, but its refusal does.
    await http()
      .get('/v1/auth/api-key/list')
      .query({ organizationId: manager.organizationId, configId: 'organization' })
      .set('Cookie', manager.cookie)
      .expect(403);

    const rows = await waitForRows(4, [admin.userId, manager.userId]);

    expect(rows.find((row) => row.action === 'auth.api_key_created')).toMatchObject({
      actor_type: 'operator',
      actor_id: admin.userId,
      resource_type: 'api_key',
      resource_id: created.id,
      metadata: { name: 'Audited', start: created.start, organizationId: admin.organizationId },
    });
    // The delete answers only `{ success }`; the label and organisation were read before it ran.
    expect(rows.find((row) => row.action === 'auth.api_key_revoked')).toMatchObject({
      actor_type: 'operator',
      actor_id: admin.userId,
      resource_type: 'api_key',
      resource_id: created.id,
      metadata: { name: 'Audited', start: created.start, organizationId: admin.organizationId },
    });
    const refusals = rows.filter(
      (row) => row.action === 'auth.permission_missing' && row.actor_id === manager.userId,
    );
    expect(refusals.map((row) => row.resource_id).sort()).toEqual([
      '/v1/auth/api-key/create',
      '/v1/auth/api-key/list',
    ]);
    refusals.forEach((row) =>
      expect(row.metadata.requiredPermission).toBe('INSUFFICIENT_API_KEY_PERMISSIONS'),
    );

    expect(JSON.stringify(rows)).not.toContain(created.key);
  });
});
