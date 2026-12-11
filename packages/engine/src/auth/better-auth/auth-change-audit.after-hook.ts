import { Logger } from '@nestjs/common';
import { ADMIN_ACCESS_UNKNOWN_ACTOR } from '../../audit/audit.types';
import type { AdminAccessAuditPort } from '../admin-access-audit.port';
import type { AuthChangeAuditPort } from '../auth-change-audit.port';
import { findPlatformRoleChange } from '../domain/superadmin-membership';
import { NO_ORGANIZATION_ACCESS_CODE } from './session-access.hook';
import {
  findApiKeyIdToRead,
  findSessionTokenToRead,
  isAuditedCall,
  isAuditedPath,
  readsCallerBeforeCall,
  toAuthChangeEvent,
  toPasswordResetEvent,
  type AuthChangeSession,
  type BeforeCallTarget,
  type StoredApiKey,
} from './auth-change-audit.hook';

/** What the `hooks.after` middleware hands over; plain values, so no better-auth type is loaded. */
export interface AuthChangeCall {
  request: unknown;
  path: string;
  body: unknown;
  returned: unknown;
  newSession: AuthChangeSession;
  /** What `hooks.before` read for a call that deletes what the after hook would read. */
  beforeCall?: BeforeCall;
}

/** Read by `hooks.before`: the caller's session and the target (a session's user or an API key), for a call that deletes either, and the role a platform role change would replace. */
export interface BeforeCall extends BeforeCallTarget {
  session?: AuthChangeSession;
  /** The target's stored platform role; set only when the call changes a role and the user exists. */
  previousRole?: string | null;
}

export interface BeforeCallReads {
  readSession(): Promise<AuthChangeSession>;
  /** The user a session token belongs to, or null when no session has it. */
  findSessionUserId(token: string): Promise<string | null>;
  /** The platform role stored for a user, or undefined when there is no such user. */
  findPlatformRole(userId: string): Promise<string | null | undefined>;
  /** The stored API key with this id, or null when there is none. */
  findApiKey(keyId: string): Promise<StoredApiKey | null>;
}

export interface AuthChangeDeps {
  /** The session of the request, read again because `ctx.context.session` is empty after the call. */
  readSession(): Promise<AuthChangeSession>;
  record: AuthChangeAuditPort['record'];
}

const REMOVE_MEMBER_PATH = '/organization/remove-member';
const PASSWORD_RESET_PATH = '/reset-password';

const logger = new Logger('BetterAuth');

function reportFailure(path: string, error: unknown): void {
  logger.error(
    `AUTH_CHANGE_AUDIT_FAILED path=${JSON.stringify(path)} reason=${JSON.stringify(
      error instanceof Error ? error.message : 'unknown',
    )}`,
  );
}

/**
 * Audits one finished better-auth call. Never rejects: callers do not await it, and neither the
 * session lookup nor the write may fail or delay the user's change.
 */
export async function auditAuthChange(call: AuthChangeCall, deps: AuthChangeDeps): Promise<void> {
  // A call from the engine itself (the seed) has no request, and a failed call returns its error.
  if (
    !call.request ||
    call.returned instanceof Error ||
    !isAuditedCall(call.path, call.returned, call.newSession, call.body)
  ) {
    return;
  }

  try {
    // The enrolment deletes the session the request carried, so the issued one stands in.
    const session = call.beforeCall?.session ?? (await deps.readSession()) ?? call.newSession;
    const event = toAuthChangeEvent(
      call.path,
      call.body,
      call.returned,
      session,
      call.newSession,
      call.beforeCall,
    );

    if (event) {
      await deps.record(event);
    }
  } catch (error: unknown) {
    reportFailure(call.path, error);
  }
}

/**
 * Carries what `hooks.before` read to `hooks.after`, for a call that deletes the session the after
 * hook would read, the one naming its target, or the API key it names. Keyed by the request
 * better-auth hands both hooks, so concurrent calls never mix.
 */
export class BeforeCallStore {
  private readonly byRequest = new WeakMap<object, BeforeCall>();

  /** Reads what the path needs before it runs; a failed read is logged and leaves it unread. */
  async remember(
    path: string,
    request: unknown,
    body: unknown,
    reads: BeforeCallReads,
  ): Promise<void> {
    const token = findSessionTokenToRead(path, body);
    const roleTargetId = findPlatformRoleChange(path, body, undefined)?.userId;
    const apiKeyId = findApiKeyIdToRead(path, body);

    if (
      typeof request !== 'object' ||
      request === null ||
      (!readsCallerBeforeCall(path) &&
        token === undefined &&
        roleTargetId === undefined &&
        apiKeyId === undefined)
    ) {
      return;
    }

    try {
      this.byRequest.set(request, {
        session: readsCallerBeforeCall(path) ? await reads.readSession() : undefined,
        targetUserId:
          token === undefined ? undefined : ((await reads.findSessionUserId(token)) ?? undefined),
        previousRole:
          roleTargetId === undefined ? undefined : await reads.findPlatformRole(roleTargetId),
        deletedApiKey:
          apiKeyId === undefined ? undefined : ((await reads.findApiKey(apiKeyId)) ?? undefined),
      });
    } catch (error: unknown) {
      reportFailure(path, error);
    }
  }

  /** What was read, removed so the map holds nothing past the call. */
  take(request: unknown): BeforeCall | undefined {
    if (typeof request !== 'object' || request === null) {
      return undefined;
    }

    const read = this.byRequest.get(request);
    this.byRequest.delete(request);

    return read;
  }
}

export interface RoleRevertDeps {
  /** Writes the role back and returns the user's email, or undefined when no row changed. */
  restoreRole(userId: string, role: string | null): Promise<string | undefined>;
  record: AuthChangeAuditPort['record'];
}

/** Writes a role back after a failed membership sync and audits it; true when the role was written back. Never rejects. */
async function revertPlatformRole(
  target: { userId: string; role: string | null; actorId: string },
  deps: RoleRevertDeps,
): Promise<boolean> {
  const email = await deps.restoreRole(target.userId, target.role).catch((error: unknown) => {
    logger.error(
      `SUPERADMIN_ROLE_REVERT_FAILED userId=${JSON.stringify(target.userId)} reason=${JSON.stringify(
        error instanceof Error ? error.message : 'unknown',
      )}`,
    );

    return undefined;
  });

  if (email === undefined) {
    return false;
  }

  try {
    await deps.record({
      action: 'auth.user_role_change_reverted',
      actorId: target.actorId,
      resourceType: 'operator',
      resourceId: target.userId,
      metadata: { email, ...(target.role && { role: target.role }) },
    });
  } catch (error: unknown) {
    reportFailure('/admin/set-role', error);
  }

  return true;
}

/** What the operator is told when a role change's membership sync failed, by what was kept. */
export function describeMembershipSyncFailure(path: string, reverted: boolean): string {
  if (!reverted) {
    return "The role was changed, but the user's organization memberships could not be updated. They are brought in line at the next engine start.";
  }

  if (path === '/admin/create-user') {
    return 'The user was created with the role user, because their organization memberships could not be updated for the role asked for.';
  }

  if (path === '/admin/update-user') {
    return "The role change was undone because the user's organization memberships could not be updated. The other changes were saved.";
  }

  return "The role could not be changed because the user's organization memberships could not be updated. Nothing was changed.";
}

export interface MembershipSyncCall {
  userId: string;
  actorId: string;
  /** The role to write back when the sync fails; undefined when it was not read. */
  previousRole: string | null | undefined;
}

export interface MembershipSyncDeps extends RoleRevertDeps {
  syncUser(userId: string, actorId: string): Promise<void>;
  /** The error that fails the call; `reverted` says whether the earlier role was written back. */
  failure(reverted: boolean): unknown;
}

/** Syncs memberships to a changed platform role; on failure undoes the role change and throws `deps.failure()`. */
export async function syncMembershipsOrRevert(
  call: MembershipSyncCall,
  deps: MembershipSyncDeps,
): Promise<void> {
  try {
    await deps.syncUser(call.userId, call.actorId);

    return;
  } catch (error: unknown) {
    logger.error(
      `SUPERADMIN_MEMBERSHIP_SYNC_FAILED reason=${JSON.stringify(
        error instanceof Error ? error.message : 'unknown',
      )}`,
    );
  }

  const reverted =
    call.previousRole !== undefined &&
    (await revertPlatformRole(
      { userId: call.userId, role: call.previousRole, actorId: call.actorId },
      deps,
    ));

  throw deps.failure(reverted);
}

/** Audits a reset by token from better-auth's `onPasswordReset`. Never rejects, like `auditAuthChange`. */
export async function auditPasswordReset(
  user: { id: string; email?: string },
  request: unknown,
  record: AuthChangeAuditPort['record'],
): Promise<void> {
  if (!request) {
    return;
  }

  try {
    await record(toPasswordResetEvent(user));
  } catch (error: unknown) {
    reportFailure(PASSWORD_RESET_PATH, error);
  }
}

/** The better-auth error code of a `403` a handler answered, or undefined for anything else; a refused sign-in is not a refused action. */
export function findRefusalCode(returned: unknown): string | undefined {
  const error = returned as { statusCode?: unknown; body?: { code?: unknown } } | null;

  if (!(returned instanceof Error) || error?.statusCode !== 403) {
    return undefined;
  }

  const code = typeof error.body?.code === 'string' ? error.body.code : 'FORBIDDEN';

  return code === NO_ORGANIZATION_ACCESS_CODE ? undefined : code;
}

export interface RefusedCall {
  request: unknown;
  /** The better-auth path, without the base path. */
  path: string;
  /** The HTTP method and the full path the trail records. */
  endpoint: { method: string; path: string };
  code: string;
}

export interface RefusalAuditDeps {
  readSession(): Promise<AuthChangeSession>;
  record: AdminAccessAuditPort['record'];
}

/** Audits a `403` on a path whose success is audited. Never rejects, like `auditAuthChange`. */
export async function auditRefusedCall(call: RefusedCall, deps: RefusalAuditDeps): Promise<void> {
  if (!call.request || !isAuditedPath(call.path)) {
    return;
  }

  try {
    const session = await deps.readSession();

    await deps.record({
      outcome: 'permission_missing',
      endpoint: call.endpoint,
      operator: {
        userId: session?.user.id ?? ADMIN_ACCESS_UNKNOWN_ACTOR,
        email: session?.user.email ?? '',
        platformRole: session?.user.role ?? null,
        organizationId: session?.session?.activeOrganizationId ?? null,
      },
      requiredPermission: call.code,
    });
  } catch (error: unknown) {
    reportFailure(call.path, error);
  }
}

export interface MemberRemovalCall {
  request: unknown;
  path: string;
  returned: unknown;
}

export interface MemberRemovalDeps {
  readSession(): Promise<AuthChangeSession>;
  deleteSessions(userId: string): Promise<void>;
  record: AuthChangeAuditPort['record'];
}

/**
 * Signs out a member just removed: deletes their sessions and audits it with the remover as actor.
 * Never rejects; a failure is logged and the removal itself stands.
 */
export async function revokeRemovedMemberSessions(
  call: MemberRemovalCall,
  deps: MemberRemovalDeps,
): Promise<void> {
  const member = (call.returned as { member?: { userId?: unknown } } | null)?.member;

  if (
    !call.request ||
    call.path !== REMOVE_MEMBER_PATH ||
    call.returned instanceof Error ||
    typeof member?.userId !== 'string'
  ) {
    return;
  }

  try {
    await deps.deleteSessions(member.userId);

    await deps.record({
      action: 'auth.user_sessions_revoked',
      actorId: (await deps.readSession())?.user.id ?? ADMIN_ACCESS_UNKNOWN_ACTOR,
      resourceType: 'operator',
      resourceId: member.userId,
      metadata: {},
    });
  } catch (error: unknown) {
    reportFailure(call.path, error);
  }
}
