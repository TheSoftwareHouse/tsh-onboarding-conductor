import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import { DEVELOPMENT_ENCRYPTION_KEY } from '../src/config/encryption.config';
import {
  createOperator,
  deleteOperators,
  OPERATOR_PASSWORD,
  signIn,
  type Operator,
} from './admin-session.support';
import { startE2eServer } from './e2e-server';

// The engine refuses to start without a master key (ADR 0068); the stack's own is the development key.
const ORIGINAL_ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ?? DEVELOPMENT_ENCRYPTION_KEY;

const PANEL_ORIGIN = 'http://localhost:5173';
const UPDATE_ROUTE = '/v1/auth/organization/update';
const ORGANIZATION_UPDATED_ACTION = 'auth.organization_updated';
const ROW_WAIT_TIMEOUT_MS = 5000;
const ROW_POLL_INTERVAL_MS = 50;

describe('organization rename through better-auth (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let pool: Pool;
  let admin: Operator;
  let manager: Operator;
  let otherAdmin: Operator;
  let originalName: string;

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  // Without `organizationId` (the panel's body), better-auth targets the session's active organization.
  const rename = (operator: Operator, name: string, organizationId?: string) =>
    request(getApp().getHttpServer())
      .post(UPDATE_ROUTE)
      .set('Cookie', operator.cookie)
      .set('Origin', PANEL_ORIGIN)
      .send({ data: { name }, organizationId });

  const readName = async (): Promise<string> => {
    const { rows } = await pool.query('SELECT "name" FROM auth."organization" WHERE "id" = $1', [
      admin.organizationId,
    ]);

    return rows[0].name;
  };

  // The audit write is fire-and-forget, so poll for the row. Through the entity: `metadata` is encrypted at rest.
  const waitForUpdateRows = async (): Promise<AuditLogEntity[]> => {
    const deadline = Date.now() + ROW_WAIT_TIMEOUT_MS;

    for (;;) {
      const rows = await getApp()
        .get(DataSource)
        .getRepository(AuditLogEntity)
        .find({ where: { action: ORGANIZATION_UPDATED_ACTION, actorId: admin.userId } });

      if (rows.length > 0 || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, ROW_POLL_INTERVAL_MS));
    }
  };

  beforeAll(async () => {
    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = PANEL_ORIGIN;

    const { AppModule } = await import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await startE2eServer(app);
    pool = app.get<Pool>(BETTER_AUTH_POOL);

    admin = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

    // A plain user joined to the admin's organization as manager.
    const user = await createOperator(app);
    await pool.query(
      'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
      [randomUUID(), admin.organizationId, user.userId, 'manager'],
    );
    manager = { ...user, cookie: await signIn(app, user.email, OPERATOR_PASSWORD) };

    // Admin of an organization of its own, never a member of the admin's.
    otherAdmin = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

    originalName = await readName();
  }, 60000);

  afterAll(async () => {
    if (app) {
      await pool.query('UPDATE auth."organization" SET "name" = $1 WHERE "id" = $2', [
        originalName,
        admin.organizationId,
      ]);
      await getApp()
        .get(DataSource)
        .query('DELETE FROM audit_log WHERE action = $1 AND actor_id = $2', [
          ORGANIZATION_UPDATED_ACTION,
          admin.userId,
        ]);
      await deleteOperators(app);
      await app.close();
      app = undefined;
    }

    if (ORIGINAL_ENCRYPTION_KEY === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = ORIGINAL_ENCRYPTION_KEY;
    }
  });

  it('refuses a manager and leaves the name unchanged', async () => {
    await rename(manager, 'Renamed by a manager').expect(403);

    expect(await readName()).toBe(originalName);
  });

  it('refuses an admin of another organization naming this one, and leaves the name unchanged', async () => {
    const response = await rename(
      otherAdmin,
      'Renamed from outside',
      admin.organizationId ?? undefined,
    );

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION' });
    expect(await readName()).toBe(originalName);
  });

  it('lets an admin rename the organization and audits it', async () => {
    const newName = 'E2E Organization (renamed)';

    await rename(admin, newName).expect(200);

    expect(await readName()).toBe(newName);

    const [row] = await waitForUpdateRows();

    expect(row).toMatchObject({
      action: ORGANIZATION_UPDATED_ACTION,
      actorType: 'operator',
      actorId: admin.userId,
      resourceType: 'organization',
      resourceId: admin.organizationId,
    });
    expect(row.metadata).toMatchObject({ organizationId: admin.organizationId });
  });
});
