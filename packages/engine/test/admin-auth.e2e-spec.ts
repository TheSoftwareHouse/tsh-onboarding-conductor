import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Controller, Get, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client, type Pool } from 'pg';
import request from 'supertest';
import { startE2eServer } from './e2e-server';
import {
  changePassword,
  createOperator,
  deleteOperators,
  OPERATOR_EMAIL_DOMAIN,
  OPERATOR_PASSWORD,
  signIn,
} from './admin-session.support';

const PANEL_ORIGIN = 'http://localhost:5173';

process.env.NODE_ENV = 'test';
process.env.MODE = 'api-only';
process.env.PORT = '3002';
process.env.DATABASE_URL =
  'postgres://orchestrator:orchestrator_pass@localhost:5432/e2e_admin_auth?sslmode=disable';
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
import { AuditModule } from '../src/audit/audit.module';
import { AdminRoute } from '../src/auth/admin-route.decorator';
import { AuthModule } from '../src/auth/auth.module';
import { BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';

const PERMISSION_PROBE_ROUTE = '/v1/e2e/permission-probe';

/**
 * A route only this spec mounts, needing two permissions of which `manager` holds one, so the
 * real better-auth check is seen refusing a role that lacks any of them. No production route can
 * show that: every role holding `agreement:read` also holds `workflow:read`.
 */
@Controller('v1/e2e/permission-probe')
class PermissionProbeController {
  @Get()
  @AdminRoute({ resource: 'workflow', action: 'read' }, { resource: 'connector', action: 'read' })
  probe(): { ok: true } {
    return { ok: true };
  }
}

@Module({ imports: [AuthModule, AuditModule], controllers: [PermissionProbeController] })
class PermissionProbeModule {}

/**
 * This spec demotes superadmins to assert the last-superadmin rule and boots the seed twice, so it
 * runs in a database of its own, created on the shared stack's server and dropped afterwards.
 * Nothing it does can reach the developer's seeded superadmin. `DATABASE_URL` above names it
 * statically because the config module reads the environment when `AppModule` is imported.
 */
const ISOLATED_DATABASE = 'e2e_admin_auth';

/** Runs `statement` against the server's maintenance database, which can create and drop others. */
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

const READ_ROUTES = ['/v1/onboardings', '/v1/admin/audit'];
/** Guard runs before validation and the handler, so this refuses a body-less call with no side effect. */
const WRITE_ROUTE = '/v1/admin/encryption/keys';

/**
 * `config` is set on the `ConfigService` before the app starts. Changing `process.env` instead would
 * be too late: the config module read the environment when `AppModule` was imported, and a value
 * the developer's `.env` carries would win.
 */
async function bootApp(config: Record<string, string> = {}): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, PermissionProbeModule],
  }).compile();
  const configService = moduleRef.get(ConfigService);
  for (const [key, value] of Object.entries(config)) {
    configService.set(key, value);
  }
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await startE2eServer(app);

  return app;
}

/**
 * The real engine with `ADMIN_AUTH_ENABLED=true`: every guard outcome, driven with real better-auth
 * session cookies over HTTP. Requires the local stack (`pnpm test:e2e` brings it up).
 */
describe('Admin endpoint authentication (e2e)', () => {
  let app: NestExpressApplication;
  let pool: Pool;

  beforeAll(async () => {
    await runAdminStatement(`DROP DATABASE IF EXISTS ${ISOLATED_DATABASE} WITH (FORCE)`);
    await runAdminStatement(`CREATE DATABASE ${ISOLATED_DATABASE}`);
    app = await bootApp();
    pool = app.get<Pool>(BETTER_AUTH_POOL);
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await runAdminStatement(`DROP DATABASE IF EXISTS ${ISOLATED_DATABASE} WITH (FORCE)`);
  });

  /**
   * Leaves `keepId` as the only active superadmin so the last-superadmin rule is assertable. Only
   * the disposable operators of this spec's own database are demoted: the database is isolated
   * (see `ISOLATED_DATABASE`), so no real account can be touched, whatever state a run dies in.
   */
  async function makeOnlySuperadmin(keepId: string): Promise<void> {
    await pool.query(
      `UPDATE auth."user" SET "role" = 'user'
        WHERE "id" <> $1 AND 'superadmin' = ANY(string_to_array("role", ','))`,
      [keepId],
    );
  }

  it('answers GET /v1/auth/ok through the mounted better-auth handler', async () => {
    const response = await request(app.getHttpServer()).get('/v1/auth/ok').expect(200);

    expect(response.body).toEqual({ ok: true });
  });

  describe.each(READ_ROUTES)('%s', (route) => {
    it('answers 401 ADMIN_SESSION_REQUIRED without a session', async () => {
      const response = await request(app.getHttpServer()).get(route).expect(401);

      expect(response.body.code).toBe('ADMIN_SESSION_REQUIRED');
    });

    it('answers 401 for a cookie that names no session', async () => {
      await request(app.getHttpServer())
        .get(route)
        .set('Cookie', 'better-auth.session_token=not-a-real-session')
        .expect(401);
    });

    it('answers 200 for a credential superadmin without TOTP, which is opt-in', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin' });

      await request(app.getHttpServer()).get(route).set('Cookie', operator.cookie).expect(200);
    });

    it('answers 403 ADMIN_PERMISSION_MISSING for a user whose membership is gone', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });
      await pool.query('DELETE FROM auth."member" WHERE "userId" = $1', [operator.userId]);

      const response = await request(app.getHttpServer())
        .get(route)
        .set('Cookie', operator.cookie)
        .expect(403);

      expect(response.body.code).toBe('ADMIN_PERMISSION_MISSING');
    });

    it('answers 200 for a superadmin with TOTP', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });

      await request(app.getHttpServer()).get(route).set('Cookie', operator.cookie).expect(200);
    });
  });

  it('gives a single-organization member that organization as active in a fresh session and lets them read', async () => {
    const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

    const { rows } = await pool.query(
      `SELECT s."activeOrganizationId" FROM auth."session" s
         JOIN auth."user" u ON u."id" = s."userId" WHERE u."id" = $1`,
      [operator.userId],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].activeOrganizationId).toBe(operator.organizationId);
    await request(app.getHttpServer())
      .get('/v1/onboardings')
      .set('Cookie', operator.cookie)
      .expect(200);
  });

  it('answers 403 ADMIN_PERMISSION_MISSING when a member lacks the route permission', async () => {
    const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

    const response = await request(app.getHttpServer())
      .post(WRITE_ROUTE)
      .set('Cookie', operator.cookie)
      .expect(403);

    expect(response.body.code).toBe('ADMIN_PERMISSION_MISSING');
  });

  describe('a route naming several permissions', () => {
    it('refuses a manager, who holds workflow:read but not connector:read', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

      const response = await request(app.getHttpServer())
        .get(PERMISSION_PROBE_ROUTE)
        .set('Cookie', operator.cookie)
        .expect(403);

      expect(response.body.code).toBe('ADMIN_PERMISSION_MISSING');
    });

    it('grants an admin, who holds both', async () => {
      const operator = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

      await request(app.getHttpServer())
        .get(PERMISSION_PROBE_ROUTE)
        .set('Cookie', operator.cookie)
        .expect(200, { ok: true });
    });

    it('lets a manager past the guard of GET /v1/admin/agreements/:key/workflows, which needs agreement:read and workflow:read', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

      // Past the guard, an unknown key reaches the handler and answers its own 404.
      const response = await request(app.getHttpServer())
        .get('/v1/admin/agreements/no-such-agreement/workflows')
        .set('Cookie', operator.cookie)
        .expect(404);

      expect(response.body.code).toBe('AGREEMENT_FAMILY_NOT_FOUND');
    });
  });

  describe('GET /v1/admin/session', () => {
    it('answers 401 without a session', async () => {
      await request(app.getHttpServer()).get('/v1/admin/session').expect(401);
    });

    it('tells a manager their role and the manager permissions, and the routes agree', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

      const response = await request(app.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', operator.cookie)
        .expect(200);

      expect(response.body).toEqual({
        userId: operator.userId,
        email: operator.email,
        platformRole: null,
        organizationId: operator.organizationId,
        organizationRole: 'manager',
        permissions: [
          'onboarding:read',
          'onboarding:review',
          'onboarding:export',
          'workflow:read',
          'workflow:write',
          'workflow:publish',
          'agreement:read',
          'agreement:write',
          'customer:read',
          'customer:write',
          'settings:read',
          'business:read',
        ],
        passwordChangeRequired: false,
      });
      expect(response.body.permissions.filter((p: string) => p.startsWith('apiKey:'))).toEqual([]);

      const connectors = await request(app.getHttpServer())
        .get('/v1/admin/connectors')
        .set('Cookie', operator.cookie)
        .expect(403);
      expect(connectors.body.code).toBe('ADMIN_PERMISSION_MISSING');

      // The workflow editor's picker: identity only, under workflow:read.
      const options = await request(app.getHttpServer())
        .get('/v1/admin/connectors/options')
        .set('Cookie', operator.cookie)
        .expect(200);
      expect(options.body.connectors.length).toBeGreaterThan(0);
      options.body.connectors.forEach((connector: Record<string, unknown>) =>
        expect(Object.keys(connector).sort()).toEqual(['configured', 'id', 'name', 'type']),
      );

      // Past the guard: a member may publish, so the unknown workflow is a 404, not a 403.
      const publish = await request(app.getHttpServer())
        .post('/v1/admin/workflows/no-such-workflow/versions/1/publish')
        .set('Cookie', operator.cookie);
      expect(publish.status).not.toBe(403);
    });

    it('tells an admin the engine and organization management permissions, never team or ac', async () => {
      const operator = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

      const response = await request(app.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', operator.cookie)
        .expect(200);

      expect(response.body.organizationRole).toBe('admin');
      expect(response.body.permissions).toEqual(
        expect.arrayContaining([
          'connector:write',
          'customer:read',
          'customer:write',
          'settings:read',
          'settings:write',
          'business:read',
          'audit:read',
          'member:update',
          'invitation:create',
          'organization:update',
          'apiKey:create',
          'apiKey:read',
          'apiKey:update',
          'apiKey:delete',
        ]),
      );
      expect(response.body.permissions).not.toContain('organization:delete');
      expect(response.body.permissions.filter((p: string) => /^(team|ac):/.test(p))).toEqual([]);
    });

    it('lists the admin permissions of an organisation for a superadmin, who is an admin of every one', async () => {
      await createOperator(app, { organizationRole: 'admin' });
      const operator = await createOperator(app, { platformRole: 'superadmin' });

      const response = await request(app.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', operator.cookie)
        .expect(200);

      expect(response.body).toMatchObject({
        platformRole: 'superadmin',
        organizationRole: 'admin',
      });
      expect(response.body.organizationId).not.toBeNull();
      expect(response.body.permissions).toContain('invitation:create');
    });
  });

  describe('cross-site writes', () => {
    it('refuses a write carrying a valid session cookie from another origin with 403 ADMIN_ORIGIN_REFUSED', async () => {
      // What a forged form post from a sibling subdomain looks like: the Lax cookie rides along.
      const operator = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

      const response = await request(app.getHttpServer())
        .post(WRITE_ROUTE)
        .set('Cookie', operator.cookie)
        .set('Origin', 'https://evil.example.com')
        .expect(403);

      expect(response.body.code).toBe('ADMIN_ORIGIN_REFUSED');
    });

    it('judges a write from the admin panel by its session as before', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

      const response = await request(app.getHttpServer())
        .post(WRITE_ROUTE)
        .set('Cookie', operator.cookie)
        .set('Origin', PANEL_ORIGIN)
        .expect(403);

      // Past the origin check: refused only for the member's missing permission.
      expect(response.body.code).toBe('ADMIN_PERMISSION_MISSING');
    });

    it('does not judge the origin of a read', async () => {
      const operator = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

      await request(app.getHttpServer())
        .get('/v1/onboardings')
        .set('Cookie', operator.cookie)
        .set('Origin', 'https://evil.example.com')
        .expect(200);
    });
  });

  describe('organization roles', () => {
    const authPost = (path: string, operator: { cookie: string }, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/v1/auth${path}`)
        .set('Cookie', operator.cookie)
        .set('Origin', PANEL_ORIGIN)
        .send(body);

    async function joinAs(organizationId: string, role: 'admin' | 'manager') {
      const user = await createOperator(app);
      const memberId = randomUUID();
      await pool.query(
        'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
        [memberId, organizationId, user.userId, role],
      );
      const cookie = await signIn(app, user.email, OPERATOR_PASSWORD);

      return { ...user, cookie, memberId };
    }

    it('makes the creator of a new organization an admin', async () => {
      const operator = await createOperator(app, { organizationRole: 'admin' });

      const { rows } = await pool.query('SELECT "role" FROM auth."member" WHERE "userId" = $1', [
        operator.userId,
      ]);

      expect(rows).toEqual([{ role: 'admin' }]);
    });

    it('lets an admin make another member an admin', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });
      const member = await joinAs(admin.organizationId!, 'manager');

      await authPost('/organization/update-member-role', admin, {
        memberId: member.memberId,
        role: 'admin',
        organizationId: admin.organizationId,
      }).expect(200);
    });

    it('refuses a member who tries to make themselves an admin', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });
      const member = await joinAs(admin.organizationId!, 'manager');

      const response = await authPost('/organization/update-member-role', member, {
        memberId: member.memberId,
        role: 'admin',
        organizationId: admin.organizationId,
      });

      expect(response.status).toBe(403);
    });

    it('refuses an invitation to the owner role, which no longer exists', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });

      const response = await authPost('/organization/invite-member', admin, {
        email: `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`,
        role: 'owner',
        organizationId: admin.organizationId,
      });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });

    it('refuses an invitation to the built-in member role, which is not an engine role', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });

      const response = await authPost('/organization/invite-member', admin, {
        email: `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`,
        role: 'member',
        organizationId: admin.organizationId,
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('Role not found: member');
    });

    it('stores an accepted manager invitation as manager, and the session reports it', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });
      const invitee = await createOperator(app);

      const invited = await authPost('/organization/invite-member', admin, {
        email: invitee.email,
        role: 'manager',
        organizationId: admin.organizationId,
      }).expect(200);
      // Signing in before accepting is allowed by the pending invitation.
      invitee.cookie = await signIn(app, invitee.email, OPERATOR_PASSWORD);
      await authPost('/organization/accept-invitation', invitee, {
        invitationId: invited.body.id,
      }).expect(200);
      await authPost('/organization/set-active', invitee, {
        organizationId: admin.organizationId,
      }).expect(200);

      const { rows } = await pool.query(
        'SELECT "role" FROM auth."member" WHERE "userId" = $1 AND "organizationId" = $2',
        [invitee.userId, admin.organizationId],
      );
      expect(rows).toEqual([{ role: 'manager' }]);

      const session = await request(app.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', invitee.cookie)
        .expect(200);
      expect(session.body.organizationRole).toBe('manager');
    });
  });

  describe('sign-in without an organization', () => {
    const authPost = (path: string, operator: { cookie: string }, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/v1/auth${path}`)
        .set('Cookie', operator.cookie)
        .set('Origin', PANEL_ORIGIN)
        .send(body);
    const signInRequest = (email: string) =>
      request(app.getHttpServer())
        .post('/v1/auth/sign-in/email')
        .send({ email, password: OPERATOR_PASSWORD });
    const countSessions = async (userId: string) =>
      (await pool.query('SELECT 1 FROM auth."session" WHERE "userId" = $1', [userId])).rowCount;

    it('refuses a removed manager with 403 NO_ORGANIZATION_ACCESS until they are invited again', async () => {
      const admin = await createOperator(app, { organizationRole: 'admin' });
      const manager = await createOperator(app, { organizationRole: 'manager' });
      await pool.query('UPDATE auth."member" SET "organizationId" = $1 WHERE "userId" = $2', [
        admin.organizationId,
        manager.userId,
      ]);

      await authPost('/organization/remove-member', admin, {
        memberIdOrEmail: manager.email,
        organizationId: admin.organizationId,
      }).expect(200);
      expect(await countSessions(manager.userId)).toBe(0);

      const refused = await signInRequest(manager.email).expect(403);

      expect(refused.body).toEqual({
        code: 'NO_ORGANIZATION_ACCESS',
        message: 'Your account has no access to any organization.',
      });
      expect(refused.headers['set-cookie']).toBeUndefined();
      expect(await countSessions(manager.userId)).toBe(0);

      await authPost('/organization/invite-member', admin, {
        email: manager.email,
        role: 'manager',
        organizationId: admin.organizationId,
      }).expect(200);

      await signInRequest(manager.email).expect(200);
      expect(await countSessions(manager.userId)).toBe(1);
    });
  });

  describe('better-auth admin and organization endpoints', () => {
    it('lets a credential superadmin without TOTP change a role', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin' });
      const target = await createOperator(app);

      await request(app.getHttpServer())
        .post('/v1/auth/admin/set-role')
        .set('Cookie', operator.cookie)
        .send({ userId: target.userId, role: 'superadmin' })
        .expect(200);
    });

    it('applies the query string of a GET, such as the list-users role filter', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });
      await createOperator(app);

      const response = await request(app.getHttpServer())
        .get('/v1/auth/admin/list-users')
        .query({ filterField: 'role', filterValue: 'superadmin', filterOperator: 'eq', limit: 100 })
        .set('Cookie', operator.cookie)
        .expect(200);
      const roles = (response.body.users as Array<{ role: string }>).map((user) => user.role);

      expect(roles).toContain('superadmin');
      expect(roles.every((role) => role === 'superadmin')).toBe(true);
    });

    it('refuses impersonation to a superadmin with TOTP', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });
      const target = await createOperator(app);

      const response = await request(app.getHttpServer())
        .post('/v1/auth/admin/impersonate-user')
        .set('Cookie', operator.cookie)
        .send({ userId: target.userId })
        .expect(403);

      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('refuses to create an organization, even to a superadmin', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });
      const slug = `refused-${randomUUID()}`;

      await request(app.getHttpServer())
        .post('/v1/auth/organization/create')
        .set('Cookie', operator.cookie)
        .send({ name: 'Second organization', slug })
        .expect(403);

      const { rowCount } = await pool.query('SELECT 1 FROM auth."organization" WHERE "slug" = $1', [
        slug,
      ]);
      expect(rowCount).toBe(0);
    });

    it('answers 404 to deleting an organization and leaves it in place', async () => {
      const operator = await createOperator(app, { organizationRole: 'admin', twoFactor: true });

      await request(app.getHttpServer())
        .post('/v1/auth/organization/delete')
        .set('Cookie', operator.cookie)
        .send({ organizationId: operator.organizationId })
        .expect(404);

      const { rowCount } = await pool.query('SELECT 1 FROM auth."organization" WHERE "id" = $1', [
        operator.organizationId,
      ]);
      expect(rowCount).toBe(1);
    });

    it('refuses to demote the last superadmin', async () => {
      const operator = await createOperator(app, { platformRole: 'superadmin', twoFactor: true });

      await makeOnlySuperadmin(operator.userId);

      const response = await request(app.getHttpServer())
        .post('/v1/auth/admin/set-role')
        .set('Cookie', operator.cookie)
        .send({ userId: operator.userId, role: 'user' })
        .expect(403);

      expect(response.body.code).toBe('LAST_SUPERADMIN');
    });
  });

  describe('invite-only sign-up', () => {
    it('refuses email sign-up without an invitation and creates no user', async () => {
      const email = `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;

      await request(app.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .send({ email, password: OPERATOR_PASSWORD, name: 'Uninvited' })
        .expect(403);

      const { rowCount } = await pool.query('SELECT 1 FROM auth."user" WHERE "email" = $1', [
        email,
      ]);
      expect(rowCount).toBe(0);
    });

    async function inviteNewAddress(): Promise<{ email: string; invitationId: string }> {
      const inviter = await createOperator(app, { organizationRole: 'admin' });
      const email = `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;
      const invitationId = randomUUID();
      await pool.query(
        `INSERT INTO auth."invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "inviterId")
         VALUES ($1, $2, $3, 'manager', 'pending', now() + interval '1 day', $4)`,
        [invitationId, inviter.organizationId, email, inviter.userId],
      );

      return { email, invitationId };
    }

    async function findUser(email: string) {
      const { rows } = await pool.query(
        'SELECT "emailVerified" FROM auth."user" WHERE "email" = $1',
        [email],
      );

      return rows[0] as { emailVerified: boolean } | undefined;
    }

    it('accepts email sign-up that names its invitation, and marks the address verified', async () => {
      const { email, invitationId } = await inviteNewAddress();

      await request(app.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .send({ email, password: OPERATOR_PASSWORD, name: 'Invitee', invitationId })
        .expect(200);

      expect(await findUser(email)).toEqual({ emailVerified: true });
    });

    it('refuses email sign-up that knows an invited address but not the mailed invitation', async () => {
      // Taking over an invitation needs only the address without this check.
      const { email } = await inviteNewAddress();

      await request(app.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .send({ email, password: OPERATOR_PASSWORD, name: 'Squatter' })
        .expect(403);
      await request(app.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .send({ email, password: OPERATOR_PASSWORD, name: 'Squatter', invitationId: randomUUID() })
        .expect(403);

      expect(await findUser(email)).toBeUndefined();
    });

    it("refuses email sign-up that names another address's invitation", async () => {
      const invited = await inviteNewAddress();
      const email = `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;

      await request(app.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .send({
          email,
          password: OPERATOR_PASSWORD,
          name: 'Squatter',
          invitationId: invited.invitationId,
        })
        .expect(403);

      expect(await findUser(email)).toBeUndefined();
    });
  });

  it('leaves health unauthenticated and asks the onboarding start endpoint for an API key', async () => {
    await request(app.getHttpServer()).get('/v1/health/live').expect(200);
    // A consumer route wants an organization API key, not a session cookie.
    const response = await request(app.getHttpServer())
      .post('/v1/onboardings')
      .send({})
      .expect(401);
    expect(response.body.code).toBe('API_KEY_REQUIRED');
  });

  describe('superadmin seed', () => {
    const seedEmail = `seed-${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;
    const seedConfig = {
      AUTH_SUPERADMIN_EMAIL: seedEmail,
      AUTH_SUPERADMIN_PASSWORD: OPERATOR_PASSWORD,
    };
    const defaultOrganizationId = `(SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1)`;

    const bootSeed = async (): Promise<void> => {
      const seeded = await bootApp(seedConfig);
      await seeded.close();
    };

    const findDefaultOrganizationRoles = async (): Promise<unknown[]> => {
      const { rows } = await pool.query(
        `SELECT m."role" FROM auth."member" m
           JOIN auth."user" u ON u."id" = m."userId"
          WHERE u."email" = $1 AND m."organizationId" = ${defaultOrganizationId}`,
        [seedEmail],
      );

      return rows;
    };

    it('creates exactly one superadmin across two boots', async () => {
      // Each boot publishes the file workflows into every organization, so the ones the cases above
      // left behind would only make the two boots slow.
      await deleteOperators(app);

      const keep = await createOperator(app);

      await makeOnlySuperadmin(keep.userId);

      await bootSeed();
      await bootSeed();

      const { rows } = await pool.query(
        `SELECT "email" FROM auth."user" WHERE 'superadmin' = ANY(string_to_array("role", ','))`,
      );
      expect(rows).toEqual([{ email: seedEmail }]);
      await expect(signIn(app, seedEmail, OPERATOR_PASSWORD)).resolves.toEqual(expect.any(String));
    }, 90000);

    describe('with the seeded superadmin', () => {
      beforeAll(async () => {
        const { rowCount } = await pool.query('SELECT 1 FROM auth."user" WHERE "email" = $1', [
          seedEmail,
        ]);

        if (rowCount === 0) {
          const keep = await createOperator(app);

          await makeOnlySuperadmin(keep.userId);
        }

        await bootSeed();
      }, 90000);

      it('makes the seeded superadmin one admin member of the default organization across boots', async () => {
        await bootSeed();

        expect(await findDefaultOrganizationRoles()).toEqual([{ role: 'admin' }]);
      }, 90000);

      it('restores a deleted admin membership with exactly one row on the next boot', async () => {
        await pool.query(
          `DELETE FROM auth."member"
            WHERE "organizationId" = ${defaultOrganizationId}
              AND "userId" = (SELECT "id" FROM auth."user" WHERE "email" = $1)`,
          [seedEmail],
        );
        expect(await findDefaultOrganizationRoles()).toEqual([]);

        await bootSeed();

        expect(await findDefaultOrganizationRoles()).toEqual([{ role: 'admin' }]);
      }, 90000);

      it('holds the seeded superadmin to a password change, then lets them invite into the default organization', async () => {
        const cookie = await signIn(app, seedEmail, OPERATOR_PASSWORD);
        const { rows } = await pool.query(
          'SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1',
        );
        const invite = () =>
          request(app.getHttpServer())
            .post('/v1/auth/organization/invite-member')
            .set('Cookie', cookie)
            .send({
              email: `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`,
              role: 'manager',
              organizationId: rows[0].id,
            });

        const session = await request(app.getHttpServer())
          .get('/v1/admin/session')
          .set('Cookie', cookie)
          .expect(200);
        expect(session.body.passwordChangeRequired).toBe(true);

        const engineRefusal = await request(app.getHttpServer())
          .get('/v1/admin/workflows')
          .set('Cookie', cookie)
          .expect(403);
        expect(engineRefusal.body.code).toBe('ADMIN_PASSWORD_CHANGE_REQUIRED');

        const authRefusal = await invite().expect(403);
        expect(authRefusal.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

        const unchanged = await request(app.getHttpServer())
          .post('/v1/auth/change-password')
          .set('Origin', PANEL_ORIGIN)
          .set('Cookie', cookie)
          .send({ currentPassword: OPERATOR_PASSWORD, newPassword: OPERATOR_PASSWORD })
          .expect(403);
        expect(unchanged.body.code).toBe('PASSWORD_UNCHANGED');

        await changePassword(app, cookie, OPERATOR_PASSWORD, `${OPERATOR_PASSWORD}-changed`);

        const changed = await request(app.getHttpServer())
          .get('/v1/admin/session')
          .set('Cookie', cookie)
          .expect(200);
        expect(changed.body.passwordChangeRequired).toBe(false);

        await invite().expect(200);
      });
    });
  });
});
