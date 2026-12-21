/** Plain data shared by `@AdminRoute(...)` and the organization plugin's access control. */
export const ADMIN_PERMISSION_STATEMENTS = {
  onboarding: ['read', 'review', 'export'],
  workflow: ['read', 'write', 'publish'],
  connector: ['read', 'write'],
  encryption: ['read', 'write'],
  audit: ['read'],
  agreement: ['read', 'write'],
  customer: ['read', 'write'],
  settings: ['read', 'write'],
  business: ['read'],
  apiKey: ['create', 'read', 'update', 'delete'],
  signingSecret: ['read', 'write'],
  notification: ['read', 'resend'],
} as const;

export type AdminResource = keyof typeof ADMIN_PERMISSION_STATEMENTS;
export type AdminPermission = {
  [R in AdminResource]: { resource: R; action: (typeof ADMIN_PERMISSION_STATEMENTS)[R][number] };
}[AdminResource];

/** Permissions as `resource:action`, comma-separated, for logs and audit rows. */
export function formatPermissions(permissions: readonly AdminPermission[]): string {
  return permissions.map(({ resource, action }) => `${resource}:${action}`).join(',');
}

type AdminStatements = {
  [R in AdminResource]: readonly (typeof ADMIN_PERMISSION_STATEMENTS)[R][number][];
};

export type OrganizationRole = 'admin' | 'manager';

/** Engine statements each organization role holds, on top of the library's own organization grants. */
export const ORGANIZATION_ROLE_PERMISSIONS: Record<OrganizationRole, AdminStatements> = {
  admin: ADMIN_PERMISSION_STATEMENTS,
  manager: {
    onboarding: ['read', 'review', 'export'],
    workflow: ['read', 'write', 'publish'],
    connector: [],
    encryption: [],
    audit: [],
    agreement: ['read', 'write'],
    customer: ['read', 'write'],
    settings: ['read'],
    business: ['read'],
    apiKey: [],
    signingSecret: [],
    notification: [],
  },
};

export type StatementMap = Readonly<Record<string, readonly string[]>>;

/** The slice of better-auth's organization access exports the statement maps need, as plain data. */
export type LibraryOrganizationAccess = {
  defaultStatements: StatementMap;
  adminAc: { statements: StatementMap };
  memberAc: { statements: StatementMap };
};

/** The one place the library's organization statements and the engine's are merged, for the factory and the session endpoint. */
export function buildOrganizationStatements(library: LibraryOrganizationAccess): {
  all: StatementMap;
  roles: Record<OrganizationRole, StatementMap>;
} {
  return {
    all: { ...library.defaultStatements, ...ADMIN_PERMISSION_STATEMENTS },
    roles: {
      admin: {
        ...library.adminAc.statements,
        ...ORGANIZATION_ROLE_PERMISSIONS.admin,
      },
      manager: { ...library.memberAc.statements, ...ORGANIZATION_ROLE_PERMISSIONS.manager },
    },
  };
}

/** Library resources nothing can use: teams and dynamic access control are not enabled. */
const UNUSED_LIBRARY_RESOURCES = new Set(['team', 'ac']);

/** `resource:action` for every statement, leaving out the resources nothing can use. */
export function listPermissions(statements: StatementMap): string[] {
  return Object.entries(statements)
    .filter(([resource]) => !UNUSED_LIBRARY_RESOURCES.has(resource))
    .flatMap(([resource, actions]) => actions.map((action) => `${resource}:${action}`));
}

/**
 * The admin plugin's user-management statements; `impersonate` is deliberately absent, and so is
 * `update`: `/admin/update-user` would let `data.role` / `data.banned` bypass the last-superadmin guard.
 */
export const SUPERADMIN_PERMISSIONS = {
  user: ['create', 'list', 'set-role', 'ban', 'delete', 'set-password', 'get'],
  session: ['list', 'revoke', 'delete'],
} as const;

export const SUPERADMIN_ROLE = 'superadmin';

/** Exactly one engine organisation role; a comma-joined or array value is not one. */
export const isOrganizationRole = (role: unknown): role is OrganizationRole =>
  typeof role === 'string' &&
  Object.prototype.hasOwnProperty.call(ORGANIZATION_ROLE_PERMISSIONS, role);

/** better-auth stores several roles as one comma-separated string (`user,superadmin`). */
export const hasSuperadminRole = (role: string | string[] | null | undefined): boolean =>
  (Array.isArray(role) ? role : (role ?? '').split(',')).includes(SUPERADMIN_ROLE);
