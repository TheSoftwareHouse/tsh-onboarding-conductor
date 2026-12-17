import type { AdminSessionVerifierPort, AdminSession } from './admin-session-verifier.port';
import { AdminSessionController } from './admin-session.controller';
import type { AdminAuthenticatedRequest } from './admin-session.guard';
import {
  ADMIN_PERMISSION_STATEMENTS,
  buildOrganizationStatements,
  listPermissions,
  type OrganizationRole,
} from './domain/admin-permissions';

/** Plain-data stand-in for better-auth's organization access exports. */
const LIBRARY = {
  defaultStatements: {
    organization: ['update', 'delete'],
    member: ['create', 'update', 'delete'],
    invitation: ['create', 'cancel'],
    team: ['create', 'update', 'delete'],
    ac: ['create', 'read', 'update', 'delete'],
  },
  adminAc: {
    statements: {
      organization: ['update'],
      member: ['create', 'update', 'delete'],
      invitation: ['create', 'cancel'],
      team: ['create', 'update', 'delete'],
      ac: ['create', 'read', 'update', 'delete'],
    },
  },
  memberAc: {
    statements: { organization: [], member: [], invitation: [], team: [], ac: ['read'] },
  },
};

const ROLES = buildOrganizationStatements(LIBRARY).roles;

const SESSION: AdminSession = {
  userId: 'user-1',
  email: 'anna@tsh.io',
  platformRole: null,
  activeOrganizationId: 'org-1',
  passwordChangeRequired: false,
};

function createSut({
  session = SESSION as AdminSession | undefined,
  role = null as OrganizationRole | null,
  authEnabled = true,
}: { session?: AdminSession; role?: OrganizationRole | null; authEnabled?: boolean } = {}) {
  const verifier = {
    resolve: jest.fn(),
    hasPermission: jest.fn(),
    resolveOrganizationRole: jest.fn().mockResolvedValue(role),
  } satisfies AdminSessionVerifierPort;
  const sut = new AdminSessionController(authEnabled ? verifier : null, authEnabled ? ROLES : null);
  const request = {
    headers: { cookie: 'a=b' },
    adminSession: session,
  } as AdminAuthenticatedRequest;

  return { sut, verifier, request };
}

describe('AdminSessionController', () => {
  it('lists engine, member, invitation and organization statements for an admin, never team or ac', async () => {
    const { sut, request } = createSut({ role: 'admin' });

    const result = await sut.get(request);

    expect(result.organizationRole).toBe('admin');
    expect(result.permissions).toEqual(
      expect.arrayContaining([
        ...listPermissions(ADMIN_PERMISSION_STATEMENTS),
        'member:create',
        'member:update',
        'member:delete',
        'invitation:create',
        'invitation:cancel',
        'organization:update',
      ]),
    );
    expect(result.permissions).not.toContain('organization:delete');
    expect(result.permissions.filter((p) => /^(team|ac):/.test(p))).toEqual([]);
  });

  it('lists the manager statements for a manager, with no member:update and no invitation:create', async () => {
    const { sut, request } = createSut({ role: 'manager' });

    const result = await sut.get(request);

    expect(result).toEqual({
      userId: 'user-1',
      email: 'anna@tsh.io',
      platformRole: null,
      organizationId: 'org-1',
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
  });

  it('says when the operator must still change their password', async () => {
    const { sut, request } = createSut({ session: { ...SESSION, passwordChangeRequired: true } });

    await expect(sut.get(request)).resolves.toMatchObject({ passwordChangeRequired: true });
  });

  it('applies no superadmin rule: a superadmin with no organization holds nothing', async () => {
    const { sut, verifier, request } = createSut({
      session: { ...SESSION, platformRole: 'superadmin', activeOrganizationId: null },
    });

    const result = await sut.get(request);

    expect(result.platformRole).toBe('superadmin');
    expect(result.permissions).toEqual([]);
    expect(verifier.resolveOrganizationRole).not.toHaveBeenCalled();
  });

  it('lists nothing when the session has no active organization', async () => {
    const { sut, request } = createSut({ session: { ...SESSION, activeOrganizationId: null } });

    await expect(sut.get(request)).resolves.toMatchObject({
      organizationId: null,
      organizationRole: null,
      permissions: [],
    });
  });

  it('lists nothing when the operator holds no role in the active organization', async () => {
    const { sut, request } = createSut({ role: null });

    await expect(sut.get(request)).resolves.toMatchObject({
      organizationRole: null,
      permissions: [],
    });
  });

  it('lists every engine statement with admin auth off', async () => {
    const { sut, request } = createSut({ authEnabled: false, session: undefined });

    await expect(sut.get(request)).resolves.toEqual({
      userId: null,
      email: null,
      platformRole: null,
      organizationId: null,
      organizationRole: null,
      permissions: listPermissions(ADMIN_PERMISSION_STATEMENTS),
      passwordChangeRequired: false,
    });
  });
});
