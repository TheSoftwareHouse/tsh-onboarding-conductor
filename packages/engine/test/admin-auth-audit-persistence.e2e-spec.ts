import 'reflect-metadata';
import { createHmac, randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Pool } from 'pg';
import { DataSource, type FindOptionsWhere, In, MoreThanOrEqual } from 'typeorm';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import { SuperadminMembershipService } from '../src/auth/superadmin-membership.service';
import { startE2eServer } from './e2e-server';
import {
  createOperator,
  deleteOperators,
  OPERATOR_PASSWORD,
  signIn,
  type Operator,
} from './admin-session.support';

const PANEL_ORIGIN = 'http://localhost:5173';

process.env.NODE_ENV = 'test';
process.env.MODE = 'api-only';
process.env.PORT = '3005';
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
process.env.ADMIN_PANEL_ORIGIN = PANEL_ORIGIN;
process.env.ADMIN_AUTH_ENABLED = 'true';

import { AppModule } from '../src/app.module';
import { AUTH_CHANGE_ACTIONS } from '../src/audit/audit.types';

const AUTH_CHANGE_ACTIONS_UNDER_TEST: readonly string[] = AUTH_CHANGE_ACTIONS;
/** Every organisation created here also grants the shared database's super admins, which these tests do not assert on. */
const ASSERTED_AUTH_CHANGE_ACTIONS = AUTH_CHANGE_ACTIONS_UNDER_TEST.filter(
  (action) => !action.startsWith('auth.superadmin_membership_'),
);
/** How long a test polls for the audit rows a fire-and-forget write leaves. */
const ROW_WAIT_TIMEOUT_MS = 5000;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** The current RFC 6238 code (SHA-1, 30 s, 6 digits) for the secret an `otpauth://` URI carries. */
function totpCode(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get('secret')!;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of secret.replace(/=+$/, '')) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;

  return String(binary % 1_000_000).padStart(6, '0');
}

type AuditRow = {
  action: string;
  actor_type: string;
  actor_id: string;
  resource_type: string;
  resource_id: string;
  metadata: Record<string, unknown>;
  occurred_at: Date;
};

/**
 * Every other audit assertion in this repository stops at the port: they prove the guard *asked*
 * for a row. This one runs the whole way into Postgres and back out through the admin API, which
 * is what "auditable" actually has to mean — the row has to survive the jsonb constraints, the
 * repository, and the read-path metadata filter.
 *
 * Requires the local stack (`pnpm stack:up`).
 */
describe('Admin access audit persistence (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let dataSource: DataSource;
  let startedAt: Date;

  /** A TOTP-enrolled organization member: may read, may not write encryption. */
  const memberOperator = (): Promise<Operator> =>
    createOperator(app!, { organizationRole: 'manager', twoFactor: true });

  /** Reads through the entity: `metadata` is encrypted at rest, so SQL cannot see its contents. */
  async function readAuditRows(where: FindOptionsWhere<AuditLogEntity>): Promise<AuditRow[]> {
    const rows = await dataSource.getRepository(AuditLogEntity).find({
      where,
      order: { occurredAt: 'ASC', id: 'ASC' },
    });

    return rows.map((row) => ({
      action: row.action,
      actor_type: row.actorType,
      actor_id: row.actorId,
      resource_type: row.resourceType,
      resource_id: row.resourceId,
      metadata: row.metadata,
      occurred_at: row.occurredAt,
    }));
  }

  /**
   * The guard records without awaiting, so the row lands shortly after the response. Polling for
   * it is the honest way to assert on a deliberately fire-and-forget write.
   */
  async function waitForRows(
    expectedCount: number,
    timeoutMs = ROW_WAIT_TIMEOUT_MS,
  ): Promise<AuditRow[]> {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const rows = await readAuditRows({
        resourceType: 'admin_endpoint',
        occurredAt: MoreThanOrEqual(startedAt),
      });

      if (rows.length >= expectedCount || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * The rows better-auth user changes leave, which are not filed under `admin_endpoint`. A test
   * that asserts on one action names it in `actions`: an earlier test's fire-and-forget row can
   * still land inside this test's window and would otherwise be read as the first row.
   */
  async function waitForAuthChangeRows(
    expectedCount: number,
    timeoutMs = ROW_WAIT_TIMEOUT_MS,
    actions: readonly string[] = ASSERTED_AUTH_CHANGE_ACTIONS,
  ): Promise<AuditRow[]> {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const rows = await readAuditRows({
        action: In([...actions]),
        occurredAt: MoreThanOrEqual(startedAt),
      });

      if (rows.length >= expectedCount || Date.now() > deadline) {
        return rows;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  beforeAll(async () => {
    // The real engine, wired end to end; operators sign in through real better-auth sessions.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await startE2eServer(app);
    dataSource = app.get(DataSource);
  }, 60000);

  afterAll(async () => {
    await deleteOperators(app!);
    if (dataSource?.isInitialized && startedAt) {
      await dataSource.query(
        `DELETE FROM audit_log WHERE resource_type = 'admin_endpoint' AND occurred_at >= $1`,
        [startedAt],
      );
      await dataSource.query(`DELETE FROM audit_log WHERE action = ANY($1) AND occurred_at >= $2`, [
        AUTH_CHANGE_ACTIONS_UNDER_TEST,
        startedAt,
      ]);
    }

    await app?.close();
  });

  beforeEach(async () => {
    startedAt = new Date();
    // Postgres timestamps and the JS clock can land on the same millisecond; step back so the
    // window reliably includes rows written immediately after.
    startedAt.setMilliseconds(startedAt.getMilliseconds() - 1);

    await dataSource.query(`DELETE FROM audit_log WHERE resource_type = 'admin_endpoint'`);
  });

  it('persists a granted read to the database with the operator attached', async () => {
    const operator = await memberOperator();

    await request(app!.getHttpServer())
      .get('/v1/onboardings')
      .set('Cookie', operator.cookie)
      .expect(200);

    const [row] = await waitForRows(1);

    expect(row).toMatchObject({
      action: 'auth.access_granted',
      actor_type: 'operator',
      actor_id: operator.userId,
      resource_type: 'admin_endpoint',
      resource_id: '/v1/onboardings',
    });
    expect(row.metadata).toMatchObject({
      method: 'GET',
      email: operator.email,
      organizationId: operator.organizationId,
    });
  });

  it('persists a refusal with no operator fields, so an unverified caller is never named', async () => {
    await request(app!.getHttpServer()).get('/v1/onboardings').expect(401);

    const [row] = await waitForRows(1);

    expect(row).toMatchObject({
      action: 'auth.session_missing',
      actor_type: 'anonymous',
      actor_id: 'unknown',
      resource_id: '/v1/onboardings',
    });
    expect(row.metadata).toEqual({ method: 'GET', reason: 'No valid admin session' });
  });

  it('refuses a session-less manual review decision before the onboarding is looked up', async () => {
    // The guard runs ahead of the action pipe and the lookup, so an anonymous caller gets 401 and
    // an audit row, never a 400 or 404 that would reveal whether the id exists.
    await request(app!.getHttpServer())
      .post('/v1/onboardings/01912345-6789-7abc-8def-0123456789aa/review/approve')
      .expect(401);

    const [row] = await waitForRows(1);

    expect(row).toMatchObject({
      action: 'auth.session_missing',
      actor_type: 'anonymous',
      actor_id: 'unknown',
      // The registered pattern, not the concrete path, so one route stays one auditable resource.
      resource_id: '/v1/onboardings/:id/review/:action',
    });
    expect(row.metadata).toEqual({ method: 'POST', reason: 'No valid admin session' });
  });

  it('persists a permission refusal against the operator, naming the permission', async () => {
    const operator = await memberOperator();

    await request(app!.getHttpServer())
      .post('/v1/admin/encryption/keys')
      .set('Cookie', operator.cookie)
      .expect(403);

    const rows = await waitForRows(1);
    const row = rows.find((candidate) => candidate.action === 'auth.permission_missing');

    expect(row).toMatchObject({ actor_type: 'operator', actor_id: operator.userId });
    expect(row?.metadata).toMatchObject({
      method: 'POST',
      email: operator.email,
      organizationId: operator.organizationId,
      requiredPermission: 'encryption:write',
    });
  });

  it('reads the trail back through the admin API with its metadata intact', async () => {
    // The read path filters metadata through its own allowlist, so a row can persist correctly and
    // still reach the operator stripped. This is the only assertion that covers both directions.
    // An admin: a member may not read the audit log.
    const operator = await createOperator(app!, { organizationRole: 'admin', twoFactor: true });

    await request(app!.getHttpServer())
      .get('/v1/onboardings')
      .set('Cookie', operator.cookie)
      .expect(200);
    await waitForRows(1);

    const response = await request(app!.getHttpServer())
      .get('/v1/admin/audit')
      .query({ resourceType: 'admin_endpoint', action: 'auth.access_granted' })
      .set('Cookie', operator.cookie)
      .expect(200);

    const items = response.body.items as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0]).toMatchObject({
      action: 'auth.access_granted',
      actorType: 'operator',
      actorId: operator.userId,
      resourceType: 'admin_endpoint',
      metadata: { method: 'GET', email: operator.email, organizationId: operator.organizationId },
    });
  });

  it('audits the audit endpoint itself, leaving no unrecorded way to read the trail', async () => {
    const operator = await createOperator(app!, { platformRole: 'superadmin', twoFactor: true });

    await request(app!.getHttpServer())
      .get('/v1/admin/audit')
      .set('Cookie', operator.cookie)
      .expect(200);

    const rows = await waitForRows(1);

    expect(rows.map((row) => [row.action, row.resource_id])).toContainEqual([
      'auth.access_granted',
      '/v1/admin/audit',
    ]);
  });

  it('records one row per request rather than collapsing repeated reads', async () => {
    const operator = await memberOperator();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(app!.getHttpServer())
        .get('/v1/onboardings')
        .set('Cookie', operator.cookie)
        .expect(200);
    }

    const rows = await waitForRows(3);

    expect(rows.filter((row) => row.action === 'auth.access_granted')).toHaveLength(3);
  });
  describe('user changes made through better-auth', () => {
    const authPost = (path: string, operator: Operator, body: Record<string, unknown>) =>
      request(app!.getHttpServer())
        .post(`/v1/auth${path}`)
        .set('Cookie', operator.cookie)
        .set('Origin', PANEL_ORIGIN)
        .send(body);

    it('writes one row per invitation, role change, removal, ban and unban, naming the actor', async () => {
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      const organizationId = admin.organizationId!;
      const invitee = `${randomUUID()}@e2e-operator.test`;

      const invitation = await authPost('/organization/invite-member', admin, {
        email: invitee,
        role: 'manager',
        organizationId,
      }).expect(200);

      // A plain user joined to the organization directly: HTTP sign-up is invite-only.
      const member = await createOperator(app!);
      const memberId = randomUUID();
      await app!
        .get<Pool>(BETTER_AUTH_POOL)
        .query(
          'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
          [memberId, organizationId, member.userId, 'manager'],
        );

      await authPost('/organization/update-member-role', admin, {
        memberId,
        role: 'admin',
        organizationId,
      }).expect(200);
      await authPost('/organization/remove-member', admin, {
        memberIdOrEmail: memberId,
        organizationId,
      }).expect(200);

      const superadmin = await createOperator(app!, { platformRole: 'superadmin' });
      const target = await createOperator(app!);
      await authPost('/admin/ban-user', superadmin, { userId: target.userId }).expect(200);
      await authPost('/admin/unban-user', superadmin, { userId: target.userId }).expect(200);

      const rows = await waitForAuthChangeRows(6);

      // The removal signs the member out before the response, so that row precedes `member_removed`.
      expect(rows.map((row) => row.action)).toEqual([
        'auth.invitation_created',
        'auth.member_role_changed',
        'auth.user_sessions_revoked',
        'auth.member_removed',
        'auth.user_banned',
        'auth.user_unbanned',
      ]);
      expect(
        rows.map((row) => [row.actor_type, row.actor_id, row.resource_type, row.resource_id]),
      ).toEqual([
        ['operator', admin.userId, 'invitation', invitation.body.id],
        ['operator', admin.userId, 'operator', member.userId],
        ['operator', admin.userId, 'operator', member.userId],
        ['operator', admin.userId, 'operator', member.userId],
        ['operator', superadmin.userId, 'operator', target.userId],
        ['operator', superadmin.userId, 'operator', target.userId],
      ]);
      expect(rows[0].metadata).toEqual({ email: invitee, role: 'manager', organizationId });
      expect(rows[1].metadata).toEqual({ role: 'admin', organizationId });
    });

    it('names the signed-in user for a password change that revokes their other sessions', async () => {
      const operator = await createOperator(app!, { organizationRole: 'manager' });

      await authPost('/change-password', operator, {
        currentPassword: OPERATOR_PASSWORD,
        newPassword: 'e2e-Changed-pass-456',
        revokeOtherSessions: true,
      }).expect(200);

      const [row] = await waitForAuthChangeRows(1);

      expect(row).toMatchObject({
        action: 'auth.password_changed',
        actor_id: operator.userId,
        resource_type: 'operator',
        resource_id: operator.userId,
      });
      expect(JSON.stringify(row.metadata)).not.toMatch(/Changed-pass|Operator-pass/);
    });

    it('writes the enabling once, when a TOTP code turns two-factor on, and not for a sign-in code', async () => {
      const operator = await createOperator(app!, { organizationRole: 'manager' });

      const enable = await authPost('/two-factor/enable', operator, {
        password: OPERATOR_PASSWORD,
      }).expect(200);
      const started = await waitForAuthChangeRows(1);

      // Enrolment has only started: no secret is verified yet, so two-factor is not on.
      expect(started.map((row) => row.action)).toEqual(['auth.two_factor_enrollment_started']);

      await authPost('/two-factor/verify-totp', operator, {
        code: totpCode(enable.body.totpURI),
      }).expect(200);

      const enrolled = await waitForAuthChangeRows(2);

      expect(enrolled.map((row) => [row.action, row.actor_id, row.resource_id])).toEqual([
        ['auth.two_factor_enrollment_started', operator.userId, operator.userId],
        ['auth.two_factor_enabled', operator.userId, operator.userId],
      ]);
      expect(JSON.stringify(enrolled)).not.toContain(
        new URL(enable.body.totpURI).searchParams.get('secret'),
      );

      // A later sign-in is challenged, and its code check must not write another enabling row.
      const challenge = await request(app!.getHttpServer())
        .post('/v1/auth/sign-in/email')
        .set('Origin', PANEL_ORIGIN)
        .send({ email: operator.email, password: OPERATOR_PASSWORD })
        .expect(200);
      const challengeCookie = (challenge.headers['set-cookie'] as unknown as string[])
        .map((cookie) => cookie.split(';')[0])
        .join('; ');

      await request(app!.getHttpServer())
        .post('/v1/auth/two-factor/verify-totp')
        .set('Cookie', challengeCookie)
        .set('Origin', PANEL_ORIGIN)
        .send({ code: totpCode(enable.body.totpURI) })
        .expect(200);

      expect((await waitForAuthChangeRows(3, 500)).map((row) => row.action)).toEqual([
        'auth.two_factor_enrollment_started',
        'auth.two_factor_enabled',
      ]);

      const [{ twoFactorEnabled }] = (
        await app!
          .get<Pool>(BETTER_AUTH_POOL)
          .query('SELECT "twoFactorEnabled" FROM auth."user" WHERE "id" = $1', [operator.userId])
      ).rows;

      expect(twoFactorEnabled).toBe(true);
    });

    it('writes the disabling when two-factor is turned off', async () => {
      const operator = await createOperator(app!, { organizationRole: 'manager' });
      const enable = await authPost('/two-factor/enable', operator, {
        password: OPERATOR_PASSWORD,
      }).expect(200);
      const verified = await authPost('/two-factor/verify-totp', operator, {
        code: totpCode(enable.body.totpURI),
      }).expect(200);
      const enrolled: Operator = {
        ...operator,
        cookie: (verified.headers['set-cookie'] as unknown as string[])
          .map((cookie) => cookie.split(';')[0])
          .join('; '),
      };

      await authPost('/two-factor/disable', enrolled, { password: OPERATOR_PASSWORD }).expect(200);

      const rows = await waitForAuthChangeRows(3);

      expect(rows.map((row) => row.action)).toEqual([
        'auth.two_factor_enrollment_started',
        'auth.two_factor_enabled',
        'auth.two_factor_disabled',
      ]);
      expect(rows[2]).toMatchObject({ actor_id: operator.userId });
    });

    it('writes the regeneration of backup codes, never the codes', async () => {
      const operator = await createOperator(app!, { organizationRole: 'manager' });
      const enable = await authPost('/two-factor/enable', operator, {
        password: OPERATOR_PASSWORD,
      }).expect(200);
      const verified = await authPost('/two-factor/verify-totp', operator, {
        code: totpCode(enable.body.totpURI),
      }).expect(200);
      const enrolled: Operator = {
        ...operator,
        cookie: (verified.headers['set-cookie'] as unknown as string[])
          .map((cookie) => cookie.split(';')[0])
          .join('; '),
      };

      const generated = await authPost('/two-factor/generate-backup-codes', enrolled, {
        password: OPERATOR_PASSWORD,
      }).expect(200);

      const rows = await waitForAuthChangeRows(3);

      expect(summarize([rows[2]])).toEqual([
        ['auth.two_factor_backup_codes_generated', operator.userId, 'operator', operator.userId],
      ]);
      expect(JSON.stringify(rows)).not.toContain((generated.body.backupCodes as string[])[0]);
    });

    it('names the reset user for a password reset by token, which carries no session', async () => {
      const operator = await createOperator(app!);
      const token = randomUUID();
      const pool = app!.get<Pool>(BETTER_AUTH_POOL);
      // A reset clears the first-sign-in flag too (ADR 0076).
      await pool.query(`UPDATE auth."user" SET "mustChangePassword" = TRUE WHERE "id" = $1`, [
        operator.userId,
      ]);
      // The row `/request-password-reset` writes before mailing the link, so no mail is read.
      await pool.query(
        `INSERT INTO auth."verification" ("id", "identifier", "value", "expiresAt") VALUES ($1, $2, $3, now() + interval '1 hour')`,
        [randomUUID(), `reset-password:${token}`, operator.userId],
      );

      await request(app!.getHttpServer())
        .post('/v1/auth/reset-password')
        .set('Origin', PANEL_ORIGIN)
        .send({ token, newPassword: 'e2e-Reset-pass-789' })
        .expect(200);

      const [row] = await waitForAuthChangeRows(1);

      expect(row).toMatchObject({
        action: 'auth.password_reset',
        actor_type: 'operator',
        actor_id: operator.userId,
        resource_type: 'operator',
        resource_id: operator.userId,
      });
      expect(JSON.stringify(row.metadata)).not.toMatch(/Reset-pass|token/);

      const { rows: flag } = await pool.query<{ mustChangePassword: boolean }>(
        `SELECT "mustChangePassword" FROM auth."user" WHERE "id" = $1`,
        [operator.userId],
      );
      expect(flag[0].mustChangePassword).toBe(false);
    });

    it('writes nothing for a call better-auth refused', async () => {
      const admin = await createOperator(app!, { organizationRole: 'admin' });

      await authPost('/organization/remove-member', admin, {
        memberIdOrEmail: randomUUID(),
        organizationId: admin.organizationId,
      }).expect(400);

      // Settle: an audit row would land within the poll window of a successful call.
      expect(await waitForAuthChangeRows(1, 500)).toEqual([]);
    });

    it('audits a 403 on a better-auth path as permission_missing, and writes nothing for a 400', async () => {
      const member = await createOperator(app!, { organizationRole: 'manager' });
      const {
        rows: [{ id: memberId }],
      } = await app!
        .get<Pool>(BETTER_AUTH_POOL)
        .query('SELECT "id" FROM auth."member" WHERE "userId" = $1', [member.userId]);

      await authPost('/organization/update-member-role', member, {
        memberId,
        role: 'admin',
        organizationId: member.organizationId,
      }).expect(403);

      const [row] = await waitForRows(1);

      expect(row).toMatchObject({
        action: 'auth.permission_missing',
        actor_type: 'operator',
        actor_id: member.userId,
        resource_id: '/v1/auth/organization/update-member-role',
      });
      expect(row.metadata).toMatchObject({
        method: 'POST',
        email: member.email,
        requiredPermission: 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER',
      });

      await authPost('/organization/remove-member', member, {
        memberIdOrEmail: randomUUID(),
        organizationId: member.organizationId,
      }).expect(400);

      expect(await waitForRows(2, 500)).toHaveLength(1);
    });

    it('audits the refusal of a super admin membership change, which hooks.before throws', async () => {
      const superadmin = await createOperator(app!, { platformRole: 'superadmin' });
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      // No organization is created over HTTP (ADR 0055), so the reconcile grants the fixture's one.
      await app!.get(SuperadminMembershipService).reconcile();
      const {
        rows: [{ id: memberId }],
      } = await app!
        .get<Pool>(BETTER_AUTH_POOL)
        .query('SELECT "id" FROM auth."member" WHERE "userId" = $1 AND "organizationId" = $2', [
          superadmin.userId,
          admin.organizationId,
        ]);

      await authPost('/organization/remove-member', admin, {
        memberIdOrEmail: memberId,
        organizationId: admin.organizationId,
      }).expect(403);

      const [row] = await waitForRows(1);

      expect(row).toMatchObject({
        action: 'auth.permission_missing',
        actor_id: admin.userId,
        resource_id: '/v1/auth/organization/remove-member',
      });
      expect(row.metadata).toMatchObject({ requiredPermission: 'SUPERADMIN_MEMBERSHIP' });
    });

    it('signs out a removed member and audits it with the remover as actor', async () => {
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      const member = await createOperator(app!);
      const pool = app!.get<Pool>(BETTER_AUTH_POOL);
      const memberId = randomUUID();
      await pool.query(
        'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
        [memberId, admin.organizationId, member.userId, 'manager'],
      );
      member.cookie = await signIn(app!, member.email, OPERATOR_PASSWORD);

      await authPost('/organization/remove-member', admin, {
        memberIdOrEmail: memberId,
        organizationId: admin.organizationId,
      }).expect(200);

      const { rows: sessions } = await pool.query(
        'SELECT 1 FROM auth."session" WHERE "userId" = $1',
        [member.userId],
      );
      expect(sessions).toEqual([]);
      await request(app!.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', member.cookie)
        .expect(401);

      const rows = await waitForAuthChangeRows(2);
      const revoked = rows.filter((row) => row.action === 'auth.user_sessions_revoked');

      expect(revoked).toHaveLength(1);
      expect(revoked[0]).toMatchObject({
        actor_id: admin.userId,
        resource_type: 'operator',
        resource_id: member.userId,
      });
    });

    /** Each row as `[action, actor, resource type, resource id]`; the writes are not awaited, so order is not asserted. */
    const summarize = (rows: AuditRow[]) =>
      rows.map((row) => [row.action, row.actor_id, row.resource_type, row.resource_id]);

    it('writes one row for an organization update, naming the actor', async () => {
      // No one may create or delete an organization over HTTP (ADR 0055), so only an update is audited.
      const operator = await createOperator(app!, { organizationRole: 'admin' });
      const organizationId = operator.organizationId!;

      await authPost('/organization/update', operator, {
        organizationId,
        data: { name: 'E2E Audited Organization (renamed)' },
      }).expect(200);

      const rows = await waitForAuthChangeRows(1);

      expect(summarize(rows)).toEqual([
        ['auth.organization_updated', operator.userId, 'organization', organizationId],
      ]);
      expect(rows[0].metadata.organizationId).toBe(organizationId);
    });

    it('names the inviter or the invitee for each step of an invitation, and the leaver', async () => {
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      const organizationId = admin.organizationId!;
      // Created server-side, so it has an account without the invitation it is about to receive.
      const invitee = await createOperator(app!);
      const invite = async (role: string) =>
        (
          await authPost('/organization/invite-member', admin, {
            email: invitee.email,
            role,
            organizationId,
          }).expect(200)
        ).body.id as string;

      const accepted = await invite('manager');
      // The pending invitation lets the invitee sign in before accepting.
      invitee.cookie = await signIn(app!, invitee.email, OPERATOR_PASSWORD);
      await authPost('/organization/accept-invitation', invitee, {
        invitationId: accepted,
      }).expect(200);
      await authPost('/organization/leave', invitee, { organizationId }).expect(200);

      const canceled = await invite('manager');
      await authPost('/organization/cancel-invitation', admin, { invitationId: canceled }).expect(
        200,
      );

      const rejected = await invite('admin');
      await authPost('/organization/reject-invitation', invitee, {
        invitationId: rejected,
      }).expect(200);

      const rows = await waitForAuthChangeRows(7);

      expect(summarize(rows)).toHaveLength(7);
      expect(summarize(rows)).toEqual(
        expect.arrayContaining([
          ['auth.invitation_created', admin.userId, 'invitation', accepted],
          ['auth.invitation_accepted', invitee.userId, 'invitation', accepted],
          ['auth.member_left', invitee.userId, 'operator', invitee.userId],
          ['auth.invitation_created', admin.userId, 'invitation', canceled],
          ['auth.invitation_canceled', admin.userId, 'invitation', canceled],
          ['auth.invitation_created', admin.userId, 'invitation', rejected],
          ['auth.invitation_rejected', invitee.userId, 'invitation', rejected],
        ]),
      );
      expect(rows.find((row) => row.action === 'auth.invitation_rejected')?.metadata).toEqual({
        email: invitee.email,
        role: 'admin',
        organizationId,
      });
    });

    it('writes one row per platform user change, naming the superadmin and never the password', async () => {
      const superadmin = await createOperator(app!, { platformRole: 'superadmin' });
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      const email = `${randomUUID()}@e2e-operator.test`;
      const newPassword = 'e2e-Admin-set-pass-789';

      // An HTTP create-user needs a pending invitation for the address: sign-up is invite-only.
      await authPost('/organization/invite-member', admin, {
        email,
        role: 'manager',
        organizationId: admin.organizationId,
      }).expect(200);
      const created = await authPost('/admin/create-user', superadmin, {
        email,
        password: OPERATOR_PASSWORD,
        name: 'E2E Created User',
        role: 'user',
      }).expect(200);
      const userId = created.body.user.id as string;

      await authPost('/admin/set-role', superadmin, { userId, role: 'superadmin' }).expect(200);
      await authPost('/admin/set-user-password', superadmin, { userId, newPassword }).expect(200);
      await authPost('/admin/revoke-user-sessions', superadmin, { userId }).expect(200);
      await authPost('/admin/remove-user', superadmin, { userId }).expect(200);

      // The invitation row plus five user changes.
      const rows = await waitForAuthChangeRows(6);
      const userRows = rows.filter((row) => row.resource_id === userId);

      expect(summarize(userRows)).toHaveLength(5);
      expect(summarize(userRows)).toEqual(
        expect.arrayContaining([
          ['auth.user_created', superadmin.userId, 'operator', userId],
          ['auth.user_role_changed', superadmin.userId, 'operator', userId],
          ['auth.user_password_set', superadmin.userId, 'operator', userId],
          ['auth.user_sessions_revoked', superadmin.userId, 'operator', userId],
          ['auth.user_removed', superadmin.userId, 'operator', userId],
        ]),
      );
      expect(userRows.find((row) => row.action === 'auth.user_role_changed')?.metadata).toEqual({
        email,
        role: 'superadmin',
      });
      expect(JSON.stringify(userRows.map((row) => row.metadata))).not.toMatch(
        /Admin-set-pass|Operator-pass/,
      );
    });

    it('writes the account an invitee creates by signing up, naming them as actor and target', async () => {
      const admin = await createOperator(app!, { organizationRole: 'admin' });
      const email = `${randomUUID()}@e2e-operator.test`;
      const invitation = await authPost('/organization/invite-member', admin, {
        email,
        role: 'manager',
        organizationId: admin.organizationId,
      }).expect(200);

      const signedUp = await request(app!.getHttpServer())
        .post('/v1/auth/sign-up/email')
        .set('Origin', PANEL_ORIGIN)
        .send({
          email,
          password: OPERATOR_PASSWORD,
          name: 'Invitee',
          invitationId: invitation.body.id,
        })
        .expect(200);
      const userId = signedUp.body.user.id as string;

      const rows = await waitForAuthChangeRows(2);
      const created = rows.find((row) => row.action === 'auth.user_created');

      expect(summarize([created!])).toEqual([['auth.user_created', userId, 'operator', userId]]);
      expect(created!.metadata).toEqual({ email });
      expect(JSON.stringify(created)).not.toContain(OPERATOR_PASSWORD);
    });

    it('names the owner of a single revoked session, never its token', async () => {
      const superadmin = await createOperator(app!, { platformRole: 'superadmin' });
      const target = await createOperator(app!, { organizationRole: 'manager' });
      const {
        rows: [{ token }],
      } = await app!
        .get<Pool>(BETTER_AUTH_POOL)
        .query('SELECT "token" FROM auth."session" WHERE "userId" = $1 LIMIT 1', [target.userId]);

      await authPost('/admin/revoke-user-session', superadmin, { sessionToken: token }).expect(200);

      await request(app!.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', target.cookie)
        .expect(401);

      const [row] = await waitForAuthChangeRows(1, ROW_WAIT_TIMEOUT_MS, [
        'auth.user_session_revoked',
      ]);

      expect(summarize([row])).toEqual([
        ['auth.user_session_revoked', superadmin.userId, 'operator', target.userId],
      ]);
      expect(JSON.stringify(row)).not.toContain(token);
    });

    it('names the caller who revoked their own sessions, though the call deleted the session', async () => {
      const superadmin = await createOperator(app!, { platformRole: 'superadmin' });

      await authPost('/admin/revoke-user-sessions', superadmin, {
        userId: superadmin.userId,
      }).expect(200);

      // The cookie no longer signs anyone in: the session the after hook would read is gone.
      await request(app!.getHttpServer())
        .get('/v1/admin/session')
        .set('Cookie', superadmin.cookie)
        .expect(401);

      const [row] = await waitForAuthChangeRows(1, ROW_WAIT_TIMEOUT_MS, [
        'auth.user_sessions_revoked',
      ]);

      expect(row).toMatchObject({
        action: 'auth.user_sessions_revoked',
        actor_type: 'operator',
        actor_id: superadmin.userId,
        resource_type: 'operator',
        resource_id: superadmin.userId,
      });
    });
  });
});
