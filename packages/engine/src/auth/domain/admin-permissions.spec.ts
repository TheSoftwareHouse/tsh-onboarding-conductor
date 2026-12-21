import {
  ADMIN_PERMISSION_STATEMENTS,
  ORGANIZATION_ROLE_PERMISSIONS,
  SUPERADMIN_PERMISSIONS,
  buildOrganizationStatements,
  hasSuperadminRole,
  isOrganizationRole,
  listPermissions,
} from './admin-permissions';

describe('admin permissions', () => {
  const allPermissions = Object.entries(ADMIN_PERMISSION_STATEMENTS).flatMap(
    ([resource, actions]) => actions.map((action) => `${resource}:${action}`),
  );
  const held = (role: keyof typeof ORGANIZATION_ROLE_PERMISSIONS) =>
    Object.entries(ORGANIZATION_ROLE_PERMISSIONS[role]).flatMap(([resource, actions]) =>
      actions.map((action) => `${resource}:${action}`),
    );

  it('grants manager exactly the manager permissions', () => {
    expect(held('manager').sort()).toEqual(
      [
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
      ].sort(),
    );
  });

  it.each(['connector', 'encryption', 'audit', 'apiKey', 'signingSecret', 'notification'])(
    'withholds %s from manager',
    (resource) => {
      expect(held('manager').filter((permission) => permission.startsWith(`${resource}:`))).toEqual(
        [],
      );
    },
  );

  it('lets admin read and resend notifications but not manager', () => {
    expect(held('admin')).toEqual(
      expect.arrayContaining(['notification:read', 'notification:resend']),
    );
    expect(held('manager')).not.toContain('notification:read');
  });

  it('lets manager read settings but not write them, and admin do both', () => {
    expect(held('manager')).toContain('settings:read');
    expect(held('manager')).not.toContain('settings:write');
    expect(held('admin')).toEqual(expect.arrayContaining(['settings:read', 'settings:write']));
  });

  it('grants admin every engine permission and has no owner role', () => {
    expect(held('admin').sort()).toEqual([...allPermissions].sort());
    expect(ORGANIZATION_ROLE_PERMISSIONS).not.toHaveProperty('owner');
  });

  it('merges the library statements with the engine ones per role and lists no team or ac', () => {
    const library = {
      defaultStatements: {
        organization: ['update', 'delete'],
        member: ['create'],
        team: ['create'],
        ac: ['read'],
      },
      adminAc: {
        statements: {
          organization: ['update'],
          member: ['create', 'update'],
          team: ['create'],
          invitation: ['create'],
        },
      },
      memberAc: { statements: { member: [], ac: ['read'] } },
    };

    const { all, roles } = buildOrganizationStatements(library);

    expect(all).toMatchObject({ ...library.defaultStatements, ...ADMIN_PERMISSION_STATEMENTS });
    expect(roles).not.toHaveProperty('owner');
    expect(listPermissions(roles.admin)).toEqual(
      expect.arrayContaining([
        'member:create',
        'member:update',
        'invitation:create',
        'organization:update',
        ...allPermissions,
      ]),
    );
    // Deletion is off (ADR 0055), so no role is granted it.
    expect(listPermissions(roles.admin)).not.toContain('organization:delete');
    expect(listPermissions(roles.admin)).not.toContain('team:create');
    expect(listPermissions(roles.manager)).not.toContain('ac:read');
    expect(listPermissions(roles.manager)).toContain('workflow:publish');
  });

  it('lists the API key permissions for admin and none for manager', () => {
    const library = {
      defaultStatements: {},
      adminAc: { statements: {} },
      memberAc: { statements: {} },
    };

    const { roles } = buildOrganizationStatements(library);

    expect(listPermissions(roles.admin)).toEqual(
      expect.arrayContaining(['apiKey:create', 'apiKey:read', 'apiKey:delete']),
    );
    expect(listPermissions(roles.manager).filter((p) => p.startsWith('apiKey:'))).toEqual([]);
  });

  it('keeps impersonation out of the superadmin grants', () => {
    expect(SUPERADMIN_PERMISSIONS.user).not.toContain('impersonate');
  });

  it('keeps user:update out of the superadmin grants, so /admin/update-user is refused', () => {
    expect(SUPERADMIN_PERMISSIONS.user).not.toContain('update');
  });

  it.each([
    ['superadmin', true],
    ['user,superadmin', true],
    [['user', 'superadmin'], true],
    ['user', false],
    ['superadmins', false],
    [null, false],
    [undefined, false],
  ])('hasSuperadminRole(%j) is %s', (role, expected) => {
    expect(hasSuperadminRole(role)).toBe(expected);
  });

  it.each([
    ['admin', true],
    ['manager', true],
    ['admin,manager', false],
    [['admin'], false],
    ['member', false],
    ['owner', false],
    ['toString', false],
    [undefined, false],
  ])('isOrganizationRole(%j) is %s', (role, expected) => {
    expect(isOrganizationRole(role)).toBe(expected);
  });
});
