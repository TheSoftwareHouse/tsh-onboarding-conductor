import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import request from 'supertest';
import { BETTER_AUTH, BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import type { BetterAuthInstance } from '../src/auth/better-auth/load-better-auth';
import { deleteOrganizationData } from './organization.support';

/** Every user and organization this helper creates carries these, so one query can sweep them. */
export const OPERATOR_EMAIL_DOMAIN = 'e2e-operator.test';
const ORGANIZATION_SLUG_PREFIX = 'e2e-operator-';

export const OPERATOR_PASSWORD = 'e2e-Operator-pass-123';

export interface OperatorOptions {
  /** Admin-plugin platform role; omit for a plain user. */
  platformRole?: 'superadmin';
  /** When set, the user is made a member of a fresh organization under this role. */
  organizationRole?: 'admin' | 'manager';
  /** Marks TOTP as enrolled. Applied after sign-in: setting it earlier turns sign-in into a challenge. */
  twoFactor?: boolean;
  /**
   * The organization the session acts on. Defaults to the operator's own organization for an
   * organization role and to the default organization for a superadmin, who is a member of every
   * one with the same timestamp, so the sign-in's own pick would be a tie. An operator with an
   * organization role is also made a member of another organization named here, in the same role.
   */
  activeOrganizationId?: string;
}

export interface Operator {
  /** Value for a `Cookie` request header; empty for a user with no organization, who cannot sign in. */
  cookie: string;
  userId: string;
  email: string;
  organizationId: string | null;
}

/** The plugin endpoints are not in the base instance type; these are the server-side calls used. */
type ServerApi = {
  createUser(input: {
    body: { email: string; password: string; name: string; role: string };
  }): Promise<{ user: { id: string } }>;
  createOrganization(input: {
    body: { name: string; slug: string; userId: string };
  }): Promise<{ id: string }>;
};

const authOf = (app: INestApplication) => app.get<BetterAuthInstance>(BETTER_AUTH);
const poolOf = (app: INestApplication) => app.get<Pool>(BETTER_AUTH_POOL);

/**
 * Creates an operator through the auth instance and signs them in over HTTP.
 *
 * Order matters and is fixed here: create the user and organization, sign in, and only then set
 * `twoFactorEnabled`. Setting the flag first would turn the sign-in into a TOTP challenge that
 * returns no session cookie. The user is created server-side because HTTP sign-up is invite-only.
 */
export async function createOperator(
  app: INestApplication,
  options: OperatorOptions = {},
): Promise<Operator> {
  const api = authOf(app).api as unknown as ServerApi;
  const pool = poolOf(app);
  const email = `${randomUUID()}@${OPERATOR_EMAIL_DOMAIN}`;

  const { user } = await api.createUser({
    body: {
      email,
      password: OPERATOR_PASSWORD,
      name: 'E2E Operator',
      role: options.platformRole ?? 'user',
    },
  });

  let organizationId: string | null = null;

  if (options.organizationRole) {
    // The creator becomes `admin`; any other role is a straight update of that member row.
    const organization = await api.createOrganization({
      body: {
        name: 'E2E Organization',
        slug: `${ORGANIZATION_SLUG_PREFIX}${randomUUID()}`,
        userId: user.id,
      },
    });
    organizationId = organization.id;

    if (options.organizationRole !== 'admin') {
      await pool.query('UPDATE auth."member" SET "role" = $1 WHERE "userId" = $2', [
        options.organizationRole,
        user.id,
      ]);
    }
  }

  // A user with no organization, invitation or superadmin role is refused a session.
  const cookie =
    options.organizationRole || options.platformRole
      ? await signIn(app, email, OPERATOR_PASSWORD)
      : '';

  const activeOrganizationId =
    options.activeOrganizationId ??
    organizationId ??
    (options.platformRole ? await defaultOrganizationId(pool) : null);

  if (options.organizationRole && options.activeOrganizationId) {
    await pool.query(
      'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
      [randomUUID(), options.activeOrganizationId, user.id, options.organizationRole],
    );
  }

  if (cookie && activeOrganizationId) {
    await request(app.getHttpServer())
      .post('/v1/auth/organization/set-active')
      .set('Cookie', cookie)
      .set('Origin', process.env.ADMIN_PANEL_ORIGIN as string)
      .send({ organizationId: activeOrganizationId })
      .expect(200);
  }

  if (options.twoFactor) {
    await pool.query('UPDATE auth."user" SET "twoFactorEnabled" = true WHERE "id" = $1', [user.id]);
  }

  return { cookie, userId: user.id, email, organizationId };
}

/** The default organization's id, for a spec that acts in it as an operator with an organization role. */
export const getDefaultOrganizationId = (app: INestApplication): Promise<string> =>
  defaultOrganizationId(poolOf(app));

/** The oldest organization: the one the engine's own data was backfilled into. */
async function defaultOrganizationId(pool: Pool): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1',
  );

  return rows[0].id;
}

/** Signs in over HTTP and returns the session as a `Cookie` header value. */
export async function signIn(
  app: INestApplication,
  email: string,
  password: string,
): Promise<string> {
  const response = await request(app.getHttpServer())
    .post('/v1/auth/sign-in/email')
    .send({ email, password })
    .expect(200);

  const setCookie = response.headers['set-cookie'] as unknown as string[] | undefined;

  if (!setCookie?.length) {
    throw new Error(`Sign-in for ${email} returned no session cookie`);
  }

  return setCookie.map((cookie) => cookie.split(';')[0]).join('; ');
}

/** Replaces the signed-in operator's password through better-auth, as the panel's first-sign-in screen does. */
export async function changePassword(
  app: INestApplication,
  cookie: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await request(app.getHttpServer())
    .post('/v1/auth/change-password')
    .set('Cookie', cookie)
    .set('Origin', process.env.ADMIN_PANEL_ORIGIN as string)
    .send({ currentPassword, newPassword })
    .expect(200);
}

/**
 * Removes every operator and organization `createOperator` made; sessions and members cascade.
 * The engine data those organizations own goes first: its keys to the organization are RESTRICT.
 */
export async function deleteOperators(app: INestApplication): Promise<void> {
  const pool = poolOf(app);
  const { rows } = await pool.query<{ id: string }>(
    'SELECT "id" FROM auth."organization" WHERE "slug" LIKE $1',
    [`${ORGANIZATION_SLUG_PREFIX}%`],
  );

  await deleteOrganizationData(
    pool,
    rows.map((row) => row.id),
  );
  await pool.query('DELETE FROM auth."organization" WHERE "slug" LIKE $1', [
    `${ORGANIZATION_SLUG_PREFIX}%`,
  ]);
  await pool.query('DELETE FROM auth."user" WHERE "email" LIKE $1', [`%@${OPERATOR_EMAIL_DOMAIN}`]);
}
