import {
  ADMIN_ACCESS_UNKNOWN_ACTOR,
  type AuthChangeAction,
  type AuthChangeAuditMetadata,
  type AuthChangeResourceType,
} from '../../audit/audit.types';
import type { AuthChangeEvent } from '../auth-change-audit.port';

/** The part of better-auth's session the mapper reads. */
export type AuthChangeSession =
  | {
      user: { id: string; email?: string; role?: string | null };
      session?: { token?: string; activeOrganizationId?: string | null };
    }
  | null
  | undefined;

/** The stored fields of an API key the audit row names; never the hashed `key`. */
export type StoredApiKey = { name: string | null; start: string | null; referenceId: string };

/** What `hooks.before` read about the target of a call that deletes the record naming it. */
export interface BeforeCallTarget {
  /** The user whose session the call deletes. */
  targetUserId?: string;
  /** The API key the call deletes, whose delete answers only `{ success }`. */
  deletedApiKey?: StoredApiKey;
}

type Fields = Record<string, unknown>;

type Source = BeforeCallTarget & {
  body: Fields;
  returned: Fields;
  session: AuthChangeSession;
  /** The session the call issued, when it replaced the caller's own. */
  newSession: AuthChangeSession;
};

type Target = {
  /** The id of the record the call changed. */
  resourceId: string | undefined;
  metadata: AuthChangeAuditMetadata;
};

type Mapping = {
  action: AuthChangeAction;
  resourceType: AuthChangeResourceType;
  target: (source: Source) => Target;
  /** True when the caller is the affected user, so the returned user may stand in for a missing session. */
  callerIsTarget?: boolean;
  /** Skips the call when it did not change what the action names. */
  applies?: (source: Source) => boolean;
  /** The call can delete the caller's own session, so the actor is read before it runs. */
  endsCallerSession?: boolean;
  /** The call deletes the session token in its body, so whose session it was is read before it runs. */
  deletesBodySession?: boolean;
  /** The call deletes the API key in its body, so its label and organisation are read before it runs. */
  deletesBodyApiKey?: boolean;
};

const asFields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

/** Drops absent values, so a key the call did not name never reaches the metadata. */
function metadataOf(fields: AuthChangeAuditMetadata): AuthChangeAuditMetadata {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as AuthChangeAuditMetadata;
}

const invitationTarget = (invitation: Fields, body: Fields): Target => ({
  resourceId: asString(invitation.id) ?? asString(body.invitationId),
  metadata: metadataOf({
    email: asString(invitation.email) ?? asString(body.email),
    role: asString(invitation.role) ?? asString(body.role),
    organizationId: asString(invitation.organizationId) ?? asString(body.organizationId),
  }),
});

const memberTarget = (member: Fields, body: Fields): Target => ({
  resourceId: asString(member.userId) ?? asString(body.userId),
  metadata: metadataOf({
    role: asString(member.role),
    organizationId: asString(member.organizationId) ?? asString(body.organizationId),
  }),
});

const organizationTarget = ({ returned, body }: Source): Target => {
  const organizationId = asString(returned.id) ?? asString(body.organizationId);

  return { resourceId: organizationId, metadata: metadataOf({ organizationId }) };
};

/** An `/admin/*` call that returns the changed user. */
const returnedUserTarget =
  (withRole: boolean) =>
  ({ returned, body }: Source): Target => {
    const user = asFields(returned.user);

    return {
      resourceId: asString(user.id) ?? asString(body.userId),
      metadata: metadataOf({
        email: asString(user.email),
        role: withRole ? asString(user.role) : undefined,
      }),
    };
  };

/** `/admin/update-user` answers with the user itself, not wrapped in `user`. */
const updatedUserTarget = ({ returned, body }: Source): Target => ({
  resourceId: asString(returned.id) ?? asString(body.userId),
  metadata: metadataOf({ email: asString(returned.email), role: asString(returned.role) }),
});

/** An `/admin/*` call that returns no user, so the target is the one the body names. */
const bodyUserTarget = ({ body }: Source): Target => ({
  resourceId: asString(body.userId),
  metadata: {},
});

/** A call whose target was read before the call deleted the record naming it. */
const userBeforeCallTarget = ({ targetUserId }: Source): Target => ({
  resourceId: targetUserId,
  metadata: {},
});

/** A call on the signed-in user's own account. */
const ownAccountTarget = ({ session }: Source): Target => ({
  resourceId: session?.user.id,
  metadata: metadataOf({ email: session?.user.email }),
});

/**
 * `/two-factor/verify-totp` also verifies the code at sign-in. Only the enrolment replaces a live
 * session and answers with the replaced session's token (better-auth `totp/index.mjs` ~171-178,
 * `verify-two-factor.mjs` ~104); a sign-in answers with the token of the session it just issued.
 */
function isTotpEnrolment({ returned, newSession }: Source): boolean {
  const answered = asString(returned.token);
  const issued = asString(newSession?.session?.token);

  return answered !== undefined && issued !== undefined && answered !== issued;
}

/**
 * An API key call. The plugin answers create and update with the stored key, so its id, label and
 * start are read from there; delete answers only `{ success }`, so the id comes from the body and
 * the rest from the key read before the call removed it. The plain `key` the create response also
 * carries is never read, so it cannot reach the row.
 */
const apiKeyTarget = ({ returned, body, deletedApiKey }: Source): Target => ({
  resourceId: asString(returned.id) ?? asString(body.keyId),
  metadata: metadataOf({
    name: asString(returned.name) ?? asString(deletedApiKey?.name),
    start: asString(returned.start) ?? asString(deletedApiKey?.start),
    organizationId:
      asString(returned.referenceId) ??
      asString(deletedApiKey?.referenceId) ??
      asString(body.organizationId),
    // Disabling a key stops it verifying, so an update must tell that apart from a rename.
    enabled: asBoolean(body.enabled),
  }),
});

const MAPPINGS: Record<string, Mapping> = {
  '/organization/invite-member': {
    action: 'auth.invitation_created',
    resourceType: 'invitation',
    target: ({ returned, body }) => invitationTarget(returned, body),
  },
  '/organization/cancel-invitation': {
    action: 'auth.invitation_canceled',
    resourceType: 'invitation',
    target: ({ returned, body }) => invitationTarget(returned, body),
  },
  '/organization/accept-invitation': {
    action: 'auth.invitation_accepted',
    resourceType: 'invitation',
    target: ({ returned, body }) => invitationTarget(asFields(returned.invitation), body),
  },
  '/organization/reject-invitation': {
    action: 'auth.invitation_rejected',
    resourceType: 'invitation',
    target: ({ returned, body }) => invitationTarget(asFields(returned.invitation), body),
  },
  '/organization/update-member-role': {
    action: 'auth.member_role_changed',
    resourceType: 'operator',
    target: ({ returned, body }) => memberTarget(returned, body),
  },
  '/organization/remove-member': {
    action: 'auth.member_removed',
    resourceType: 'operator',
    target: ({ returned, body }) => memberTarget(asFields(returned.member), body),
  },
  '/organization/leave': {
    action: 'auth.member_left',
    resourceType: 'operator',
    target: ({ returned, body }) => memberTarget(returned, body),
  },
  '/organization/update': {
    action: 'auth.organization_updated',
    resourceType: 'organization',
    target: organizationTarget,
  },
  '/api-key/create': {
    action: 'auth.api_key_created',
    resourceType: 'api_key',
    target: apiKeyTarget,
  },
  '/api-key/update': {
    action: 'auth.api_key_updated',
    resourceType: 'api_key',
    target: apiKeyTarget,
  },
  // Revoke is a delete, so the row names the key's label and organisation as read before the call.
  '/api-key/delete': {
    action: 'auth.api_key_revoked',
    resourceType: 'api_key',
    target: apiKeyTarget,
    deletesBodyApiKey: true,
  },
  '/admin/create-user': {
    action: 'auth.user_created',
    resourceType: 'operator',
    target: returnedUserTarget(true),
  },
  '/admin/set-role': {
    action: 'auth.user_role_changed',
    resourceType: 'operator',
    target: returnedUserTarget(true),
  },
  // Only a role change is audited; a name or ban change through this call is not a role event.
  '/admin/update-user': {
    action: 'auth.user_role_changed',
    resourceType: 'operator',
    target: updatedUserTarget,
    applies: ({ body }) => asFields(body.data).role !== undefined,
  },
  '/admin/ban-user': {
    action: 'auth.user_banned',
    resourceType: 'operator',
    target: returnedUserTarget(false),
  },
  '/admin/unban-user': {
    action: 'auth.user_unbanned',
    resourceType: 'operator',
    target: returnedUserTarget(false),
  },
  '/admin/remove-user': {
    action: 'auth.user_removed',
    resourceType: 'operator',
    target: bodyUserTarget,
  },
  '/admin/revoke-user-session': {
    action: 'auth.user_session_revoked',
    resourceType: 'operator',
    target: userBeforeCallTarget,
    // The revoked session may be the caller's own.
    endsCallerSession: true,
    deletesBodySession: true,
  },
  '/admin/set-user-password': {
    action: 'auth.user_password_set',
    resourceType: 'operator',
    target: bodyUserTarget,
  },
  '/admin/revoke-user-sessions': {
    action: 'auth.user_sessions_revoked',
    resourceType: 'operator',
    target: bodyUserTarget,
    // Revoking one's own sessions deletes the session the after hook would read.
    endsCallerSession: true,
  },
  // Invite-only: an invitee creating their own account, who is both actor and target.
  '/sign-up/email': {
    action: 'auth.user_created',
    resourceType: 'operator',
    target: returnedUserTarget(false),
    callerIsTarget: true,
  },
  '/change-password': {
    action: 'auth.password_changed',
    resourceType: 'operator',
    target: ownAccountTarget,
    callerIsTarget: true,
  },
  '/two-factor/enable': {
    action: 'auth.two_factor_enrollment_started',
    resourceType: 'operator',
    target: ownAccountTarget,
  },
  '/two-factor/verify-totp': {
    action: 'auth.two_factor_enabled',
    resourceType: 'operator',
    target: ownAccountTarget,
    applies: isTotpEnrolment,
  },
  '/two-factor/generate-backup-codes': {
    action: 'auth.two_factor_backup_codes_generated',
    resourceType: 'operator',
    target: ownAccountTarget,
  },
  '/two-factor/disable': {
    action: 'auth.two_factor_disabled',
    resourceType: 'operator',
    target: ownAccountTarget,
  },
};

const findMapping = (path: string): Mapping | undefined =>
  Object.prototype.hasOwnProperty.call(MAPPINGS, path) ? MAPPINGS[path] : undefined;

/**
 * Reads whose success writes no row but whose refusal does: a caller probing for the organisation's
 * API keys without `apiKey:read` is security evidence, as a refused admin-route read is.
 */
const REFUSAL_ONLY_AUDITED_PATHS: ReadonlySet<string> = new Set(['/api-key/list', '/api-key/get']);

/** Whether a path is one whose refusal is audited: every path whose success is, and the key reads. */
export function isAuditedPath(path: string): boolean {
  return findMapping(path) !== undefined || REFUSAL_ONLY_AUDITED_PATHS.has(path);
}

/** Whether the caller's session must be read before the call, because the call may delete it. */
export function readsCallerBeforeCall(path: string): boolean {
  return findMapping(path)?.endsCallerSession === true;
}

/** The session token a call is about to delete, so its owner can be read first; never audited itself. */
export function findSessionTokenToRead(path: string, body: unknown): string | undefined {
  return findMapping(path)?.deletesBodySession === true
    ? asString(asFields(body).sessionToken)
    : undefined;
}

/** The id of the API key a call is about to delete, so the key can be read first. */
export function findApiKeyIdToRead(path: string, body: unknown): string | undefined {
  return findMapping(path)?.deletesBodyApiKey === true ? asString(asFields(body).keyId) : undefined;
}

/** Whether a call is audited, decided before the session is read so other calls cost nothing. */
export function isAuditedCall(
  path: string,
  returned: unknown,
  newSession: AuthChangeSession,
  body?: unknown,
): boolean {
  const mapping = findMapping(path);

  return (
    mapping !== undefined &&
    (!mapping.applies ||
      mapping.applies({
        body: asFields(body),
        returned: asFields(returned),
        session: null,
        newSession,
      }))
  );
}

/** A reset by token: better-auth's `onPasswordReset` names the user, who is both actor and target. */
export function toPasswordResetEvent(user: { id: string; email?: string }): AuthChangeEvent {
  return {
    action: 'auth.password_reset',
    actorId: user.id,
    resourceType: 'operator',
    resourceId: user.id,
    metadata: metadataOf({ email: asString(user.email) }),
  };
}

/**
 * What a successful better-auth call changed, or null for a path that changes nothing worth
 * auditing. Pure, so it is specified without loading better-auth. The metadata is built from the
 * fields named above, never copied from the body or the result, so a password, token, TOTP
 * secret or backup code cannot reach it.
 */
export function toAuthChangeEvent(
  path: string,
  body: unknown,
  returned: unknown,
  session: AuthChangeSession,
  newSession?: AuthChangeSession,
  beforeCall?: BeforeCallTarget,
): AuthChangeEvent | null {
  const mapping = findMapping(path);

  if (!mapping) {
    return null;
  }

  const source: Source = {
    body: asFields(body),
    returned: asFields(returned),
    session,
    newSession,
    targetUserId: beforeCall?.targetUserId,
    deletedApiKey: beforeCall?.deletedApiKey,
  };

  if (mapping.applies && !mapping.applies(source)) {
    return null;
  }

  const target = mapping.target(source);
  const returnedUserId = mapping.callerIsTarget
    ? asString(asFields(source.returned.user).id)
    : undefined;

  return {
    action: mapping.action,
    actorId: session?.user.id ?? returnedUserId ?? ADMIN_ACCESS_UNKNOWN_ACTOR,
    resourceType: mapping.resourceType,
    resourceId: target.resourceId ?? ADMIN_ACCESS_UNKNOWN_ACTOR,
    metadata: target.metadata,
  };
}
