import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client, type Pool } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { startE2eServer } from './e2e-server';
import {
  changePassword,
  createOperator,
  OPERATOR_EMAIL_DOMAIN,
  OPERATOR_PASSWORD,
  signIn,
} from './admin-session.support';

const PANEL_ORIGIN = 'http://localhost:5173';

process.env.NODE_ENV = 'test';
process.env.MODE = 'api-only';
process.env.PORT = '3007';
process.env.DATABASE_URL =
  'postgres://orchestrator:orchestrator_pass@localhost:5432/e2e_superadmin_membership?sslmode=disable';
process.env.REDIS_URL = 'redis://127.0.0.1:6379/0';
process.env.STORAGE_DRIVER = 's3';
process.env.STORAGE_S3_BUCKET = 'orchestrator-files';
process.env.STORAGE_S3_REGION = 'us-east-1';
process.env.STORAGE_S3_ENDPOINT = 'http://127.0.0.1:3900';
process.env.STORAGE_S3_FORCE_PATH_STYLE = 'true';
process.env.STORAGE_S3_ACCESS_KEY_ID = 'onboardingdev';
process.env.STORAGE_S3_SECRET_ACCESS_KEY = 'onboardingdevsecret0123456789';
process.env.ADMIN_PANEL_ORIGIN = PANEL_ORIGIN;
process.env.ADMIN_AUTH_ENABLED = 'true';

import { AppModule } from '../src/app.module';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import { SuperadminMembershipService } from '../src/auth/superadmin-membership.service';

/** Demotes and promotes super admins, so it runs in a database of its own, like `admin-auth.e2e-spec.ts`. */
const ISOLATED_DATABASE = 'e2e_superadmin_membership';

async function runAdminStatement(statement: string): Promise<void> {
  const url = new URL(process.env.DATABASE_URL as string);
  url.pathname = '/postgres';
  const client = new Client({ connectionString: url.toString() });
  await client.connect();

  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

async function bootApp(config: Record<string, string> = {}): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const configService = moduleRef.get(ConfigService);
  for (const [key, value] of Object.entries(config)) {
    configService.set(key, value);
  }
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await startE2eServer(app);

  return app;
}

type MemberRow = {
  id: string;
  organizationId: string;
  role: string;
  superadminGrant: boolean;
  roleBeforeGrant: string | null;
};

type AuditRow = { actor_id: string; resource_id: string; metadata: Record<string, string> };

/** Requires the local stack (`pnpm stack:integration:up`). */
describe('Super admin membership (e2e)', () => {
  const seedEmail = `seed-${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;
  let app: NestExpressApplication;
  let pool: Pool;
  let dataSource: DataSource;
  let superadminId: string;
  let superadminCookie: string;
  let firstOrganizationId: string;

  const seedConfig = {
    AUTH_SUPERADMIN_EMAIL: seedEmail,
    AUTH_SUPERADMIN_PASSWORD: OPERATOR_PASSWORD,
  };

  beforeAll(async () => {
    await runAdminStatement(`DROP DATABASE IF EXISTS ${ISOLATED_DATABASE} WITH (FORCE)`);
    await runAdminStatement(`CREATE DATABASE ${ISOLATED_DATABASE}`);

    // An organisation that exists before this suite's super admin does, as in an upgraded
    // deployment. The engine no longer boots with no super admin at all (ADR 0076), so the first
    // boot seeds the shared e2e one, which is removed again before the suite's own is seeded.
    const before = await bootApp();
    const creator = await createOperator(before, { organizationRole: 'admin' });
    firstOrganizationId = creator.organizationId!;
    await before
      .get<Pool>(BETTER_AUTH_POOL)
      .query('DELETE FROM auth."user" WHERE "email" = $1', [process.env.AUTH_SUPERADMIN_EMAIL]);
    await before.close();

    app = await bootApp(seedConfig);
    pool = app.get<Pool>(BETTER_AUTH_POOL);
    dataSource = app.get(DataSource);

    const { rows } = await pool.query('SELECT "id" FROM auth."user" WHERE "email" = $1', [
      seedEmail,
    ]);
    superadminId = rows[0].id;
    superadminCookie = await signIn(app, seedEmail, OPERATOR_PASSWORD);
    await changePassword(app, superadminCookie, OPERATOR_PASSWORD, `${OPERATOR_PASSWORD}-changed`);
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await runAdminStatement(`DROP DATABASE IF EXISTS ${ISOLATED_DATABASE} WITH (FORCE)`);
  });

  const findMembers = async (userId: string): Promise<MemberRow[]> =>
    (
      await pool.query(
        `SELECT "id", "organizationId", "role", "superadminGrant", "roleBeforeGrant"
           FROM auth."member" WHERE "userId" = $1 ORDER BY "createdAt"`,
        [userId],
      )
    ).rows;

  // No HTTP call creates an organization (ADR 0055); the fixture creates one server-side, and the
  // engine-start reconcile is what makes the super admin a member of it.
  const createInOrganization = async (options: Parameters<typeof createOperator>[1]) => {
    const operator = await createOperator(app, options);
    await app.get(SuperadminMembershipService).reconcile();

    return operator;
  };

  const countOrganizations = async (): Promise<number> =>
    (await pool.query('SELECT count(*)::int AS "count" FROM auth."organization"')).rows[0].count;

  async function waitForAuditRows(action: string, userId: string, count: number) {
    const deadline = Date.now() + 5000;

    for (;;) {
      const rows: AuditRow[] = (
        await dataSource.getRepository(AuditLogEntity).find({
          where: { action, resourceId: userId },
        })
      ).map((row) => ({
        actor_id: row.actorId,
        resource_id: row.resourceId,
        metadata: row.metadata as Record<string, string>,
      }));

      if (rows.length >= count || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it('makes the seeded super admin a granted admin of an organisation that predates it', async () => {
    const members = await findMembers(superadminId);

    // Migration 0004's default organization predates the super admin too, so it is granted as well.
    expect(members).toHaveLength(await countOrganizations());
    expect(members).toEqual(
      members.map(() =>
        expect.objectContaining({ role: 'admin', superadminGrant: true, roleBeforeGrant: null }),
      ),
    );
    expect(members.map((member) => member.organizationId)).toContain(firstOrganizationId);

    const rows = await waitForAuditRows(
      'auth.superadmin_membership_granted',
      superadminId,
      members.length,
    );
    const row = rows.find((one) => one.metadata.organizationId === firstOrganizationId);

    expect(row).toMatchObject({
      actor_id: 'unknown',
      metadata: { email: seedEmail, role: 'admin', organizationId: firstOrganizationId },
    });
  });

  it('returns the grant columns from list-members', async () => {
    const creator = await createInOrganization({ organizationRole: 'admin' });

    const response = await request(app.getHttpServer())
      .get('/v1/auth/organization/list-members')
      .query({ organizationId: creator.organizationId })
      .set('Cookie', creator.cookie)
      .expect(200);

    const granted = response.body.members.find(
      (member: { userId: string }) => member.userId === superadminId,
    );
    expect(granted).toMatchObject({ role: 'admin', superadminGrant: true });
  });

  it('returns the grant columns from get-full-organization, which the panel reads members from', async () => {
    const creator = await createInOrganization({ organizationRole: 'admin' });

    const response = await request(app.getHttpServer())
      .get('/v1/auth/organization/get-full-organization')
      .query({ organizationId: creator.organizationId })
      .set('Cookie', creator.cookie)
      .expect(200);

    const granted = response.body.members.find(
      (member: { userId: string }) => member.userId === superadminId,
    );
    expect(granted).toMatchObject({ role: 'admin', superadminGrant: true });
  });

  it('promotes a member to admin everywhere and restores them on demotion', async () => {
    const member = await createInOrganization({ organizationRole: 'manager' });
    const organizations = await countOrganizations();

    await request(app.getHttpServer())
      .post('/v1/auth/admin/set-role')
      .set('Cookie', superadminCookie)
      .send({ userId: member.userId, role: 'superadmin' })
      .expect(200);

    const promoted = await findMembers(member.userId);
    expect(promoted).toHaveLength(organizations);
    expect(promoted.every((row) => row.role === 'admin' && row.superadminGrant)).toBe(true);
    expect(promoted.find((row) => row.organizationId === member.organizationId)).toMatchObject({
      roleBeforeGrant: 'manager',
    });

    const granted = await waitForAuditRows(
      'auth.superadmin_membership_granted',
      member.userId,
      organizations,
    );
    expect(granted).toHaveLength(organizations);
    expect(granted.every((row) => row.actor_id === superadminId)).toBe(true);

    await request(app.getHttpServer())
      .post('/v1/auth/admin/set-role')
      .set('Cookie', superadminCookie)
      .send({ userId: member.userId, role: 'user' })
      .expect(200);

    expect(await findMembers(member.userId)).toEqual([
      expect.objectContaining({
        organizationId: member.organizationId,
        role: 'manager',
        superadminGrant: false,
        roleBeforeGrant: null,
      }),
    ]);

    const revoked = await waitForAuditRows(
      'auth.superadmin_membership_revoked',
      member.userId,
      organizations,
    );
    expect(revoked).toHaveLength(organizations);
    expect(revoked.every((row) => row.actor_id === superadminId)).toBe(true);
  });

  it('keeps an admin who was already an admin when they stop being a super admin', async () => {
    const admin = await createInOrganization({ organizationRole: 'admin' });

    await request(app.getHttpServer())
      .post('/v1/auth/admin/set-role')
      .set('Cookie', superadminCookie)
      .send({ userId: admin.userId, role: 'superadmin' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/auth/admin/set-role')
      .set('Cookie', superadminCookie)
      .send({ userId: admin.userId, role: 'user' })
      .expect(200);

    expect(await findMembers(admin.userId)).toEqual([
      expect.objectContaining({
        organizationId: admin.organizationId,
        role: 'admin',
        superadminGrant: false,
      }),
    ]);
  });

  it('grants a super admin created through /admin/create-user an admin row in every organisation', async () => {
    const email = `created-${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;
    const inviter = await createInOrganization({ organizationRole: 'admin' });

    // An HTTP create-user needs a pending invitation for the address: sign-up is invite-only.
    await request(app.getHttpServer())
      .post('/v1/auth/organization/invite-member')
      .set('Cookie', inviter.cookie)
      .send({ email, role: 'manager', organizationId: inviter.organizationId })
      .expect(200);

    const response = await request(app.getHttpServer())
      .post('/v1/auth/admin/create-user')
      .set('Cookie', superadminCookie)
      .send({ email, password: OPERATOR_PASSWORD, name: 'Created', role: 'superadmin' })
      .expect(200);

    const members = await findMembers(response.body.user.id);
    expect(members).toHaveLength(await countOrganizations());
    expect(members.every((row) => row.role === 'admin' && row.superadminGrant)).toBe(true);
  });

  it('adds a missing pair once when two reconciles run in parallel', async () => {
    await pool.query('DELETE FROM auth."member" WHERE "userId" = $1 AND "organizationId" = $2', [
      superadminId,
      firstOrganizationId,
    ]);
    const countGrants = async (): Promise<number> =>
      (
        await dataSource.getRepository(AuditLogEntity).find({
          where: { action: 'auth.superadmin_membership_granted', resourceId: superadminId },
        })
      ).filter((row) => row.metadata.organizationId === firstOrganizationId).length;
    const grantsBefore = await countGrants();
    const memberships = app.get(SuperadminMembershipService);

    await Promise.all([memberships.reconcile(), memberships.reconcile()]);

    const rows = (await findMembers(superadminId)).filter(
      (row) => row.organizationId === firstOrganizationId,
    );
    expect(rows).toHaveLength(1);
    expect(await countGrants()).toBe(grantsBefore + 1);
  });

  it('removes a granted row left for a demoted user when the reconcile runs', async () => {
    const stale = await createInOrganization({ organizationRole: 'manager' });
    await pool.query(
      'UPDATE auth."member" SET "role" = $2, "superadminGrant" = true, "roleBeforeGrant" = NULL WHERE "userId" = $1',
      [stale.userId, 'admin'],
    );

    await app.get(SuperadminMembershipService).reconcile();

    expect(await findMembers(stale.userId)).toEqual([]);
  });

  it('undoes the role change and answers 500 when the membership sync fails', async () => {
    const target = await createInOrganization({ organizationRole: 'manager' });
    const sync = jest
      .spyOn(SuperadminMembershipService.prototype, 'syncUser')
      .mockRejectedValueOnce(new Error('sync down'));

    const response = await request(app.getHttpServer())
      .post('/v1/auth/admin/set-role')
      .set('Cookie', superadminCookie)
      .send({ userId: target.userId, role: 'superadmin' })
      .expect(500);

    sync.mockRestore();
    expect(response.body).toMatchObject({
      code: 'SUPERADMIN_MEMBERSHIP_SYNC_FAILED',
      message:
        "The role could not be changed because the user's organization memberships could not be updated. Nothing was changed.",
    });
    const { rows } = await pool.query('SELECT "role" FROM auth."user" WHERE "id" = $1', [
      target.userId,
    ]);
    expect(rows[0].role).toBe('user');
    expect(await findMembers(target.userId)).toEqual([
      expect.objectContaining({ role: 'manager', superadminGrant: false }),
    ]);
    const [reverted] = await waitForAuditRows('auth.user_role_change_reverted', target.userId, 1);
    expect(reverted).toMatchObject({ actor_id: superadminId, metadata: { role: 'user' } });
  });

  it('refuses an invitation to more than one organisation role', async () => {
    const inviter = await createInOrganization({ organizationRole: 'admin' });

    const response = await request(app.getHttpServer())
      .post('/v1/auth/organization/invite-member')
      .set('Cookie', inviter.cookie)
      .send({
        email: `multi-${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`,
        role: ['admin', 'manager'],
        organizationId: inviter.organizationId,
      })
      .expect(400);

    expect(response.body.message).toBe('Role not found: admin,manager');
  });

  describe('refusals', () => {
    it.each([
      [
        'update-member-role by id',
        'update-member-role',
        (id: string) => ({ memberId: id, role: 'manager' }),
      ],
      ['remove-member by id', 'remove-member', (id: string) => ({ memberIdOrEmail: id })],
      ['remove-member by email', 'remove-member', () => ({ memberIdOrEmail: seedEmail })],
    ])('answers 403 SUPERADMIN_MEMBERSHIP to an admin on %s', async (_label, endpoint, body) => {
      const admin = await createInOrganization({ organizationRole: 'admin' });
      const [granted] = (await findMembers(superadminId)).filter(
        (row) => row.organizationId === admin.organizationId,
      );

      const response = await request(app.getHttpServer())
        .post(`/v1/auth/organization/${endpoint}`)
        .set('Cookie', admin.cookie)
        .send({ ...body(granted.id), organizationId: admin.organizationId })
        .expect(403);

      expect(response.body).toMatchObject({
        code: 'SUPERADMIN_MEMBERSHIP',
        message: "A super admin's membership follows their platform role.",
      });
      expect((await findMembers(superadminId)).map((row) => row.id)).toContain(granted.id);
    });

    it('answers 403 SUPERADMIN_MEMBERSHIP to remove-member by email with an empty organizationId', async () => {
      const admin = await createInOrganization({ organizationRole: 'admin' });
      const countSessions = async (): Promise<number> =>
        (
          await pool.query(
            'SELECT count(*)::int AS "count" FROM auth."session" WHERE "userId" = $1',
            [superadminId],
          )
        ).rows[0].count;
      const membersBefore = await findMembers(superadminId);
      const sessionsBefore = await countSessions();

      const response = await request(app.getHttpServer())
        .post('/v1/auth/organization/remove-member')
        .set('Cookie', admin.cookie)
        .send({ memberIdOrEmail: seedEmail, organizationId: '' })
        .expect(403);

      expect(response.body.code).toBe('SUPERADMIN_MEMBERSHIP');
      expect(await findMembers(superadminId)).toEqual(membersBefore);
      expect(await countSessions()).toBe(sessionsBefore);
    });

    it('answers 403 SUPERADMIN_MEMBERSHIP when the super admin tries to leave', async () => {
      const response = await request(app.getHttpServer())
        .post('/v1/auth/organization/leave')
        .set('Cookie', superadminCookie)
        .send({ organizationId: firstOrganizationId })
        .expect(403);

      expect(response.body.code).toBe('SUPERADMIN_MEMBERSHIP');
    });
  });
});
