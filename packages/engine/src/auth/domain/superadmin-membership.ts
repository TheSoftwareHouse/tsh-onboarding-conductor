/** The organisation role a super admin holds everywhere. */
export const GRANTED_ORGANIZATION_ROLE = 'admin';

/** One `auth."member"` row, as far as the planner reads it. */
export interface MemberRow {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  superadminGrant: boolean;
  roleBeforeGrant: string | null;
}

/** A change to one user's membership of one organisation; the service applies it. */
export type MembershipChange =
  | { type: 'add'; userId: string; organizationId: string }
  | {
      type: 'grant';
      userId: string;
      organizationId: string;
      memberId: string;
      roleBeforeGrant: string;
    }
  | { type: 'restore'; userId: string; organizationId: string; memberId: string; role: string }
  | { type: 'remove'; userId: string; organizationId: string; memberId: string };

/** The user and platform role a better-auth `/admin/*` call settled on. */
export interface PlatformRoleChange {
  userId: string;
  role: string | string[] | null | undefined;
}

type Fields = Record<string, unknown>;

const asFields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

const asRole = (value: unknown): PlatformRoleChange['role'] =>
  typeof value === 'string' || Array.isArray(value) ? (value as string | string[]) : undefined;

/** The platform role a user ends a call with, or null when the call leaves the role alone. */
export function findPlatformRoleChange(
  path: string,
  body: unknown,
  returned: unknown,
): PlatformRoleChange | null {
  const { userId, role, data } = asFields(body);
  const createdUser = asFields(asFields(returned).user);

  if (path === '/admin/set-role' && typeof userId === 'string') {
    return { userId, role: asRole(role) };
  }

  if (path === '/admin/update-user' && typeof userId === 'string' && 'role' in asFields(data)) {
    return { userId, role: asRole(asFields(data).role) };
  }

  if (path === '/admin/create-user' && typeof createdUser.id === 'string') {
    return { userId: createdUser.id, role: asRole(role) };
  }

  return null;
}

/**
 * What it takes to make every given user an `admin` of every given organisation: a row where none
 * exists, and a mark on a row that does. A row already granted needs nothing, so a repeat is empty.
 */
export function planGrants(
  userIds: readonly string[],
  organizationIds: readonly string[],
  rows: readonly MemberRow[],
): MembershipChange[] {
  const rowsByPair = new Map(rows.map((row) => [`${row.userId}:${row.organizationId}`, row]));

  return userIds.flatMap((userId) =>
    organizationIds.flatMap((organizationId): MembershipChange[] => {
      const row = rowsByPair.get(`${userId}:${organizationId}`);

      if (!row) {
        return [{ type: 'add', userId, organizationId }];
      }

      return row.superadminGrant
        ? []
        : [{ type: 'grant', userId, organizationId, memberId: row.id, roleBeforeGrant: row.role }];
    }),
  );
}

/** What it takes to end the grants on a user's rows: restore the earlier role, or drop a row the grant created. */
export function planRevocations(rows: readonly MemberRow[]): MembershipChange[] {
  return rows
    .filter((row) => row.superadminGrant)
    .map((row): MembershipChange =>
      row.roleBeforeGrant === null
        ? {
            type: 'remove',
            userId: row.userId,
            organizationId: row.organizationId,
            memberId: row.id,
          }
        : {
            type: 'restore',
            userId: row.userId,
            organizationId: row.organizationId,
            memberId: row.id,
            role: row.roleBeforeGrant,
          },
    );
}
