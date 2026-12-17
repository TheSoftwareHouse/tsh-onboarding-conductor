import { hasSuperadminRole } from '../domain/admin-permissions';

export enum EndpointGuardRefusal {
  LAST_SUPERADMIN = 'LAST_SUPERADMIN',
  SUPERADMIN_MEMBERSHIP = 'SUPERADMIN_MEMBERSHIP',
  PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED',
  PASSWORD_UNCHANGED = 'PASSWORD_UNCHANGED',
}

/** Names one `auth."member"` row: by its id, or by the user and organisation it joins. */
export type MemberMatch =
  | { memberId: string }
  | { organizationId: string; userId: string }
  | { organizationId: string; email: string };

export interface EndpointGuardLookups {
  findUser(userId: string): Promise<{ role: string | null; banned: boolean } | null>;
  /** Non-banned superadmins other than the given user. */
  countActiveSuperadminsExcept(userId: string): Promise<number>;
  /** Whether the row's `admin` role comes from the platform role. */
  isGrantedMember(match: MemberMatch): Promise<boolean>;
  /** The signed-in caller of the request, with the organisation their session has active. */
  findCaller(): Promise<{
    userId: string;
    activeOrganizationId: string | null;
    mustChangePassword: boolean;
  } | null>;
}

const MEMBERSHIP_PATHS = [
  '/organization/update-member-role',
  '/organization/remove-member',
  '/organization/leave',
];

/**
 * What a caller who must still change their password may call (ADR 0076): read their session,
 * change the password, sign out. A call made with no session is never refused by this rule.
 */
const CHANGE_PASSWORD_PATH = '/change-password';
const PASSWORD_CHANGE_PATHS = ['/get-session', CHANGE_PASSWORD_PATH, '/sign-out'];

const SET_ROLE_PATH = '/admin/set-role';
const UPDATE_USER_PATH = '/admin/update-user';
const SUPERADMIN_LOSING_PATHS = [
  SET_ROLE_PATH,
  UPDATE_USER_PATH,
  '/admin/ban-user',
  '/admin/remove-user',
];

/**
 * The refusal better-auth's own endpoints owe, or null to let the request through. They never pass
 * `AdminSessionGuard`, so this keeps at least one non-banned superadmin and holds a caller who must
 * change their password to that change.
 */
export async function findEndpointGuardRefusal(
  path: string,
  body:
    | {
        memberId?: string;
        memberIdOrEmail?: string;
        organizationId?: string;
        userId?: string;
        role?: string | string[];
        data?: { role?: string | string[]; banned?: boolean; name?: string };
        currentPassword?: string;
        newPassword?: string;
      }
    | undefined,
  lookups: EndpointGuardLookups,
): Promise<EndpointGuardRefusal | null> {
  // better-auth checks only the current password and the length, so a change that keeps the
  // password would clear the first-sign-in flag on the one still in configuration (ADR 0076).
  if (
    path === CHANGE_PASSWORD_PATH &&
    body?.newPassword !== undefined &&
    body.newPassword === body.currentPassword
  ) {
    return EndpointGuardRefusal.PASSWORD_UNCHANGED;
  }

  if (!PASSWORD_CHANGE_PATHS.includes(path) && (await lookups.findCaller())?.mustChangePassword) {
    return EndpointGuardRefusal.PASSWORD_CHANGE_REQUIRED;
  }

  if (MEMBERSHIP_PATHS.includes(path)) {
    return (await isGrantedMembershipCall(path, body, lookups))
      ? EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP
      : null;
  }

  if (!SUPERADMIN_LOSING_PATHS.includes(path) || !body?.userId) {
    return null;
  }

  if (path === SET_ROLE_PATH && hasSuperadminRole(body.role)) {
    return null;
  }

  if (path === UPDATE_USER_PATH) {
    const keepsSuperadmin =
      !body.data || !('role' in body.data) || hasSuperadminRole(body.data.role);

    // Only a role change away from superadmin or a ban can remove one.
    if (keepsSuperadmin && body.data?.banned !== true) {
      return null;
    }
  }

  const target = await lookups.findUser(body.userId);

  if (!target || target.banned || !hasSuperadminRole(target.role)) {
    return null;
  }

  return (await lookups.countActiveSuperadminsExcept(body.userId)) === 0
    ? EndpointGuardRefusal.LAST_SUPERADMIN
    : null;
}

/** Whether a role change, removal or leave names a row the platform role granted. */
async function isGrantedMembershipCall(
  path: string,
  body: { memberId?: string; memberIdOrEmail?: string; organizationId?: string } | undefined,
  lookups: EndpointGuardLookups,
): Promise<boolean> {
  if (path === '/organization/update-member-role') {
    return body?.memberId ? lookups.isGrantedMember({ memberId: body.memberId }) : false;
  }

  const caller = await lookups.findCaller();

  if (path === '/organization/leave') {
    return caller && body?.organizationId
      ? lookups.isGrantedMember({ organizationId: body.organizationId, userId: caller.userId })
      : false;
  }

  if (!body?.memberIdOrEmail) {
    return false;
  }

  if (!body.memberIdOrEmail.includes('@')) {
    return lookups.isGrantedMember({ memberId: body.memberIdOrEmail });
  }

  // `||`, as better-auth resolves it (crud-members.mjs): an empty string falls back to the active one.
  const organizationId = body.organizationId || caller?.activeOrganizationId;

  return organizationId
    ? lookups.isGrantedMember({ organizationId, email: body.memberIdOrEmail })
    : false;
}
