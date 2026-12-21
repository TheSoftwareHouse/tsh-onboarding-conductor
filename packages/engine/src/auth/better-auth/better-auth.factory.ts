import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import {
  SUPERADMIN_PERMISSIONS,
  buildOrganizationStatements,
  SUPERADMIN_ROLE,
  isOrganizationRole,
} from '../domain/admin-permissions';
import { ADMIN_ACCESS_UNKNOWN_ACTOR } from '../../audit/audit.types';
import type { AdminAccessAuditPort } from '../admin-access-audit.port';
import type { AuthChangeAuditPort } from '../auth-change-audit.port';
import type { AuthMailer } from '../auth-mailer';
import { findPlatformRoleChange } from '../domain/superadmin-membership';
import type { OrganizationCreatedListeners } from '../organization-created-listeners';
import type { SuperadminMembershipService } from '../superadmin-membership.service';
import { findActiveOrganizationId } from './active-organization.hook';
import { ORGANIZATION_KEY_CONFIG_ID } from './better-auth.tokens';
import {
  auditAuthChange,
  auditPasswordReset,
  auditRefusedCall,
  BeforeCall,
  BeforeCallStore,
  describeMembershipSyncFailure,
  findRefusalCode,
  revokeRemovedMemberSessions,
  syncMembershipsOrRevert,
} from './auth-change-audit.after-hook';
import { InFlightWork } from './in-flight-work';
import { runOrganizationCreatedListeners } from './organization-created.hook';
import { buildInvitationLink } from './invitation-link';
import {
  EndpointGuardRefusal,
  findEndpointGuardRefusal,
  type MemberMatch,
} from './auth-endpoint-guards.hook';
import {
  INVITE_ONLY_REFUSAL_MESSAGE,
  UserCreationVerdict,
  judgeUserCreation,
} from './invite-only.hook';
import {
  loadBetterAuth,
  type BetterAuthInstance,
  type BetterAuthRuntime,
} from './load-better-auth';
import {
  judgeSessionCreation,
  NO_ORGANIZATION_ACCESS_CODE,
  NO_ORGANIZATION_ACCESS_MESSAGE,
} from './session-access.hook';

type AuthPlugins = Parameters<BetterAuthRuntime['betterAuth']>[0]['plugins'];

export const AUTH_BASE_PATH = '/v1/auth';

const logger = new Logger('BetterAuth');

/** better-auth's tables live in their own Postgres schema, created by migration 0003. */
const AUTH_SCHEMA_SEARCH_PATH = '-c search_path=auth';

export function createAuthPool(configService: ConfigService): Pool {
  return new Pool({
    connectionString: configService.getOrThrow<string>('DATABASE_URL'),
    options: AUTH_SCHEMA_SEARCH_PATH,
  });
}

/** The platform role better-auth's admin plugin gives a user created without one. */
const DEFAULT_PLATFORM_ROLE = 'user';

const SUPERADMIN_ROLE_MATCH = `$1 = ANY(string_to_array("role", ','))`;

/** The reads the invite-only, active-organization and endpoint-guard rules make against the auth schema. */
function createStoreLookups(pool: Pool) {
  return {
    async findInvitations(email: string) {
      const { rows } = await pool.query(
        'SELECT "id", "status", "expiresAt" FROM "invitation" WHERE lower("email") = lower($1)',
        [email],
      );

      return rows.map((row) => ({
        id: row.id as string,
        status: row.status as string,
        expiresAt: row.expiresAt as Date,
      }));
    },
    async hasMembership(userId: string) {
      const { rowCount } = await pool.query('SELECT 1 FROM "member" WHERE "userId" = $1 LIMIT 1', [
        userId,
      ]);

      return (rowCount ?? 0) > 0;
    },
    async findFirstOrganizationId(userId: string) {
      const { rows } = await pool.query(
        'SELECT "organizationId" FROM "member" WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1',
        [userId],
      );

      return (rows[0]?.organizationId as string | undefined) ?? null;
    },
    async findUser(userId: string) {
      const { rows } = await pool.query('SELECT "role", "banned" FROM "user" WHERE "id" = $1', [
        userId,
      ]);

      return rows[0]
        ? { role: rows[0].role as string | null, banned: rows[0].banned === true }
        : null;
    },
    async findPlatformRole(userId: string) {
      const { rows } = await pool.query('SELECT "role" FROM "user" WHERE "id" = $1', [userId]);

      return rows[0] ? (rows[0].role as string | null) : undefined;
    },
    async restorePlatformRole(userId: string, role: string | null) {
      const { rows } = await pool.query(
        'UPDATE "user" SET "role" = $2 WHERE "id" = $1 RETURNING "email"',
        [userId, role],
      );

      return rows[0]?.email as string | undefined;
    },
    async findSessionUserId(token: string) {
      const { rows } = await pool.query('SELECT "userId" FROM "session" WHERE "token" = $1', [
        token,
      ]);

      return (rows[0]?.userId as string | undefined) ?? null;
    },
    async clearMustChangePassword(userId: string) {
      await pool.query('UPDATE "user" SET "mustChangePassword" = FALSE WHERE "id" = $1', [userId]);
    },
    // Never the hashed `key`: the revoke row names the key, it does not carry it.
    async findApiKey(keyId: string) {
      const { rows } = await pool.query(
        'SELECT "name", "start", "referenceId" FROM "apikey" WHERE "id" = $1',
        [keyId],
      );

      return rows[0]
        ? {
            name: rows[0].name as string | null,
            start: rows[0].start as string | null,
            referenceId: rows[0].referenceId as string,
          }
        : null;
    },
    async deleteSessionsOf(userId: string) {
      await pool.query('DELETE FROM "session" WHERE "userId" = $1', [userId]);
    },
    async countActiveSuperadminsExcept(userId: string) {
      const { rows } = await pool.query(
        `SELECT count(*)::int AS "count" FROM "user" WHERE "id" <> $2 AND "banned" IS NOT TRUE AND ${SUPERADMIN_ROLE_MATCH}`,
        [SUPERADMIN_ROLE, userId],
      );

      return rows[0].count as number;
    },
    async isGrantedMember(match: MemberMatch) {
      const { rows } =
        'memberId' in match
          ? await pool.query('SELECT "superadminGrant" FROM "member" WHERE "id" = $1', [
              match.memberId,
            ])
          : await pool.query(
              `SELECT m."superadminGrant" FROM "member" m JOIN "user" u ON u."id" = m."userId"
               WHERE m."organizationId" = $1 AND ${'userId' in match ? 'u."id"' : 'lower(u."email")'} = ${'userId' in match ? '$2' : 'lower($2)'}`,
              [match.organizationId, 'userId' in match ? match.userId : match.email],
            );

      return rows[0]?.superadminGrant === true;
    },
  };
}

const ENDPOINT_GUARD_MESSAGES: Record<EndpointGuardRefusal, string> = {
  [EndpointGuardRefusal.LAST_SUPERADMIN]: 'At least one active superadmin must remain.',
  [EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP]:
    "A super admin's membership follows their platform role.",
  [EndpointGuardRefusal.PASSWORD_CHANGE_REQUIRED]:
    'Change your password before doing anything else.',
  [EndpointGuardRefusal.PASSWORD_UNCHANGED]: 'The new password must differ from the current one.',
};

/** The route that clears the first-sign-in flag once it succeeds (ADR 0076). */
const CHANGE_PASSWORD_PATH = '/change-password';

export async function createBetterAuth(
  configService: ConfigService,
  pool: Pool,
  mailer: AuthMailer,
  authChangeAudit: AuthChangeAuditPort,
  memberships: SuperadminMembershipService,
  accessAudit: AdminAccessAuditPort,
  inFlight: InFlightWork,
  organizationCreated: OrganizationCreatedListeners,
): Promise<BetterAuthInstance> {
  const { betterAuth, api, plugins, access, organizationAccess, apiKey } = await loadBetterAuth();
  const store = createStoreLookups(pool);

  const baseURL = configService.getOrThrow<string>('BETTER_AUTH_URL');
  const microsoftClientId = configService.get<string>('AUTH_MICROSOFT_CLIENT_ID');

  // Cast: the library's `Statements` wants mutable arrays; the maps are plain readonly data.
  const statements = buildOrganizationStatements(organizationAccess) as unknown as {
    all: Record<string, string[]>;
    roles: Record<'admin' | 'manager', Record<string, string[]>>;
  };
  const organizationAc = access.createAccessControl(statements.all);
  // Admin keeps the library's member / invitation management and adds the engine grants.
  const organizationRoles = {
    admin: organizationAc.newRole(statements.roles.admin),
    manager: organizationAc.newRole(statements.roles.manager),
  };

  // The library still lists `owner` and `member` among its built-in roles, so they must be refused here.
  const refuseUnknownRole = async ({ role }: { role: unknown }): Promise<void> => {
    if (!isOrganizationRole(role)) {
      throw new api.APIError('BAD_REQUEST', { message: `Role not found: ${String(role)}` });
    }
  };

  // A failed sync undoes the role change and fails the call, so no admin is left without memberships.
  const syncSuperadminMemberships = async (
    change: NonNullable<ReturnType<typeof findPlatformRoleChange>>,
    path: string,
    beforeCall: BeforeCall | undefined,
    readCaller: () => Promise<{ user: { id: string } } | null>,
  ): Promise<void> => {
    const actorId = (await readCaller().catch(() => null))?.user.id ?? ADMIN_ACCESS_UNKNOWN_ACTOR;

    await syncMembershipsOrRevert(
      {
        userId: change.userId,
        actorId,
        // A created user has no earlier role, so the default one stands in.
        previousRole:
          path === '/admin/create-user' ? DEFAULT_PLATFORM_ROLE : beforeCall?.previousRole,
      },
      {
        syncUser: (userId, actor) => memberships.syncUser(userId, actor),
        restoreRole: (userId, role) => store.restorePlatformRole(userId, role),
        record: (event) => authChangeAudit.record(event),
        failure: (reverted) =>
          new api.APIError('INTERNAL_SERVER_ERROR', {
            code: 'SUPERADMIN_MEMBERSHIP_SYNC_FAILED',
            message: describeMembershipSyncFailure(path, reverted),
          }),
      },
    );
  };

  const platformAc = access.createAccessControl(SUPERADMIN_PERMISSIONS);
  const beforeCalls = new BeforeCallStore();
  // Its own call, so nothing it does reaches the audited response's headers or context.
  const readSession = (headers: Headers | undefined) =>
    auth.api.getSession({ headers, query: { disableRefresh: true } });

  const auth = betterAuth({
    basePath: AUTH_BASE_PATH,
    baseURL,
    secret: configService.getOrThrow<string>('BETTER_AUTH_SECRET'),
    trustedOrigins: [configService.getOrThrow<string>('ADMIN_PANEL_ORIGIN')],
    database: pool,
    advanced: {
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: configService.get<string>('NODE_ENV') === 'production',
      },
      // Migration 0003 owns the schema; better-auth must never diff or touch it at runtime.
      database: { validateSchema: false },
    },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      // Not awaited: `auditPasswordReset` never rejects and must not delay the reset.
      onPasswordReset: async ({ user }, request) => {
        // A reset sets a password only its owner knows, which is all the first-sign-in change asks.
        await store.clearMustChangePassword(user.id);
        void inFlight.track(
          auditPasswordReset(user, request, (event) => authChangeAudit.record(event)),
        );
      },
      // Not awaited: a send that takes longer for a known address would reveal which exist. A
      // failure is still logged, or a broken AUTH_SMTP_URL shows only as resets that never arrive.
      sendResetPassword: async ({ user, url }) => {
        void mailer.sendPasswordReset(user.email, url).catch((error: unknown) => {
          logger.error(
            `AUTH_PASSWORD_RESET_MAIL_FAILED userId=${JSON.stringify(user.id)} reason=${JSON.stringify(
              error instanceof Error ? error.message : 'unknown',
            )}`,
          );
        });
      },
    },
    user: {
      additionalFields: {
        // Set by the seed for the password it read from configuration (ADR 0076); never input.
        mustChangePassword: {
          type: 'boolean',
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            // A `request` exists only for a call that came in over HTTP; `auth.api.*` called from
            // the engine (seed, admin createUser) has none.
            const verdict = await judgeUserCreation(
              {
                email: user.email,
                path: context?.request ? context.path : null,
                invitationId: (context?.body as { invitationId?: unknown } | undefined)
                  ?.invitationId,
              },
              store,
            );

            if (verdict === UserCreationVerdict.REFUSED) {
              throw new api.APIError('FORBIDDEN', { message: INVITE_ONLY_REFUSAL_MESSAGE });
            }

            // Naming the mailed invitation proves the address, so the account starts verified.
            return verdict === UserCreationVerdict.ALLOWED_EMAIL_PROVEN
              ? { data: { emailVerified: true } }
              : undefined;
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            const allowed = await judgeSessionCreation(
              { userId: session.userId, hasRequest: Boolean(context?.request) },
              {
                ...store,
                // Through the adapter: a sign-up's user row is not committed yet for the pool.
                findSessionUser: async (userId) => {
                  const user = (await context?.context.internalAdapter.findUserById(userId)) as {
                    email: string;
                    role?: string | null;
                  } | null;

                  return user ? { email: user.email, role: user.role ?? null } : null;
                },
              },
            );

            if (!allowed) {
              throw new api.APIError('FORBIDDEN', {
                code: NO_ORGANIZATION_ACCESS_CODE,
                message: NO_ORGANIZATION_ACCESS_MESSAGE,
              });
            }

            const activeOrganizationId = await findActiveOrganizationId(session, store);

            return activeOrganizationId ? { data: { activeOrganizationId } } : undefined;
          },
        },
      },
    },
    hooks: {
      before: api.createAuthMiddleware(async (ctx) => {
        const refusal = await findEndpointGuardRefusal(ctx.path, ctx.body, {
          ...store,
          findCaller: async () => {
            // A server-side `auth.api.*` call (the seed, admin `createUser`) carries no headers and
            // has no caller; `getSession` would throw on it.
            if (!ctx.headers) {
              return null;
            }

            const session = await readSession(ctx.headers);

            return session
              ? {
                  userId: session.user.id,
                  activeOrganizationId:
                    (session.session as { activeOrganizationId?: string | null })
                      .activeOrganizationId ?? null,
                  mustChangePassword:
                    (session.user as { mustChangePassword?: boolean | null }).mustChangePassword ===
                    true,
                }
              : null;
          },
        });

        if (refusal) {
          // `hooks.after` never runs for a refusal thrown here, so it is audited here.
          void inFlight.track(
            auditRefusedCall(
              {
                request: ctx.request,
                path: ctx.path,
                endpoint: { method: ctx.method, path: `${AUTH_BASE_PATH}${ctx.path}` },
                code: refusal,
              },
              { readSession: () => readSession(ctx.headers), record: (e) => accessAudit.record(e) },
            ),
          );

          throw new api.APIError('FORBIDDEN', {
            code: refusal,
            message: ENDPOINT_GUARD_MESSAGES[refusal],
          });
        }

        // Awaited: the call may delete the caller's or the target's session, so they are read first.
        await beforeCalls.remember(ctx.path, ctx.request, ctx.body, {
          readSession: () => readSession(ctx.headers),
          findSessionUserId: (token) => store.findSessionUserId(token),
          findPlatformRole: (userId) => store.findPlatformRole(userId),
          findApiKey: (keyId) => store.findApiKey(keyId),
        });
      }),
      after: api.createAuthMiddleware(async (ctx) => {
        const roleChange =
          ctx.context.returned instanceof Error
            ? null
            : findPlatformRoleChange(ctx.path, ctx.body, ctx.context.returned);

        const beforeCall = beforeCalls.take(ctx.request);

        if (ctx.path === CHANGE_PASSWORD_PATH && !(ctx.context.returned instanceof Error)) {
          // Awaited: the panel reads the session again as soon as this answers. The endpoint returns
          // the user it changed; the caller's session is the fallback.
          const userId =
            (ctx.context.returned as { user?: { id?: string } } | null)?.user?.id ??
            (await readSession(ctx.headers).catch(() => null))?.user.id;

          if (userId) {
            await store.clearMustChangePassword(userId);
          }
        }

        if (roleChange) {
          await inFlight.track(
            syncSuperadminMemberships(roleChange, ctx.path, beforeCall, () =>
              readSession(ctx.headers),
            ),
          );
        }

        const refusalCode = findRefusalCode(ctx.context.returned);

        if (refusalCode) {
          void inFlight.track(
            auditRefusedCall(
              {
                request: ctx.request,
                path: ctx.path,
                endpoint: { method: ctx.method, path: `${AUTH_BASE_PATH}${ctx.path}` },
                code: refusalCode,
              },
              { readSession: () => readSession(ctx.headers), record: (e) => accessAudit.record(e) },
            ),
          );
        }

        // Awaited: a removed member must be signed out before the response, so no request slips through.
        await revokeRemovedMemberSessions(
          { request: ctx.request, path: ctx.path, returned: ctx.context.returned },
          {
            readSession: () => readSession(ctx.headers),
            deleteSessions: (userId) => store.deleteSessionsOf(userId),
            record: (event) => authChangeAudit.record(event),
          },
        );

        // Not awaited: `auditAuthChange` never rejects and must not delay the user's change.
        void inFlight.track(
          auditAuthChange(
            {
              request: ctx.request,
              path: ctx.path,
              body: ctx.body,
              returned: ctx.context.returned,
              newSession: ctx.context.newSession,
              beforeCall,
            },
            {
              readSession: () => readSession(ctx.headers),
              record: (event) => authChangeAudit.record(event),
            },
          ),
        );
      }),
    },
    ...(microsoftClientId && {
      socialProviders: {
        microsoft: {
          clientId: microsoftClientId,
          clientSecret: configService.getOrThrow<string>('AUTH_MICROSOFT_CLIENT_SECRET'),
          tenantId: configService.getOrThrow<string>('AUTH_MICROSOFT_TENANT_ID'),
        },
      },
    }),
    // Cast: the engine's relaxed `strictNullChecks` makes the organization and admin plugin types
    // structurally incompatible with `BetterAuthPlugin`; the runtime shapes are the library's own.
    plugins: [
      plugins.twoFactor({ issuer: configService.getOrThrow<string>('ENVIRONMENT_NAME') }),
      plugins.organization({
        sendInvitationEmail: ({ id, email, organization, inviter }, request) =>
          mailer.sendInvitation(
            email,
            organization.name,
            inviter.user.name,
            buildInvitationLink(id, request?.headers.get('origin'), {
              engineUrl: baseURL,
              panelOrigin: configService.getOrThrow<string>('ADMIN_PANEL_ORIGIN'),
            }),
          ),
        ac: organizationAc,
        roles: organizationRoles,
        // One organization in the MVP (ADR 0055): migration 0004 creates it, nobody adds or removes one.
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        creatorRole: 'admin',
        organizationHooks: {
          beforeCreateInvitation: ({ invitation }) => refuseUnknownRole(invitation),
          beforeUpdateMemberRole: ({ newRole }) => refuseUnknownRole({ role: newRole }),
          beforeAddMember: ({ member }) => refuseUnknownRole(member),
          afterCreateOrganization: ({ organization }) =>
            runOrganizationCreatedListeners(organization.id, organizationCreated),
        },
        schema: {
          member: {
            additionalFields: {
              superadminGrant: {
                type: 'boolean',
                required: true,
                defaultValue: false,
                input: false,
              },
              roleBeforeGrant: { type: 'string', required: false, input: false },
            },
          },
        },
      }),
      apiKey.apiKey([
        {
          configId: ORGANIZATION_KEY_CONFIG_ID,
          // Owned by the organisation, not a user: the plugin then checks the caller's member role
          // against `apiKey:*` (held by admins only) on create, list, update and delete.
          references: 'organization',
          // Echoes the `osk_live_…` scheme of the original specification, so a leaked key is recognisable.
          defaultPrefix: 'osk_',
          // The default limit (10 requests a day) would throttle consumer traffic once routes verify keys.
          rateLimit: { enabled: false },
          // A key must never become an operator session on `/v1/admin/*` or `/v1/auth/*`.
          enableSessionForAPIKeys: false,
          // Matches the admin panel's 64-character label limit; the plugin's default of 32 would refuse 33-64.
          maximumNameLength: 64,
          // Keys have no expiry (ADR 0073), so a client must not be able to set one.
          keyExpiration: { disableCustomExpiresTime: true },
        },
      ]),
      plugins.admin({
        ac: platformAc,
        roles: {
          [SUPERADMIN_ROLE]: platformAc.newRole(SUPERADMIN_PERMISSIONS),
          [DEFAULT_PLATFORM_ROLE]: platformAc.newRole({ user: [], session: [] }),
        },
        adminRoles: [SUPERADMIN_ROLE],
      }),
    ] as unknown as AuthPlugins,
    // Cast: same relaxed-`strictNullChecks` mismatch as the plugins above, now also in the hooks' context types.
  }) as unknown as BetterAuthInstance;

  return auth;
}
