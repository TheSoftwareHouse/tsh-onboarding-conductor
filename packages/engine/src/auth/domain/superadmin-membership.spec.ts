import {
  findPlatformRoleChange,
  planGrants,
  planRevocations,
  type MemberRow,
} from './superadmin-membership';

const row = (overrides: Partial<MemberRow> = {}): MemberRow => ({
  id: 'm1',
  organizationId: 'org-1',
  userId: 'u1',
  role: 'manager',
  superadminGrant: false,
  roleBeforeGrant: null,
  ...overrides,
});

describe('planGrants', () => {
  it('adds a granted admin row where the user has none', () => {
    expect(planGrants(['u1'], ['org-1', 'org-2'], [])).toEqual([
      { type: 'add', userId: 'u1', organizationId: 'org-1' },
      { type: 'add', userId: 'u1', organizationId: 'org-2' },
    ]);
  });

  it('promotes a member row and remembers the role', () => {
    expect(planGrants(['u1'], ['org-1'], [row()])).toEqual([
      {
        type: 'grant',
        userId: 'u1',
        organizationId: 'org-1',
        memberId: 'm1',
        roleBeforeGrant: 'manager',
      },
    ]);
  });

  it('marks an admin row granted without changing the role', () => {
    expect(planGrants(['u1'], ['org-1'], [row({ role: 'admin' })])).toEqual([
      {
        type: 'grant',
        userId: 'u1',
        organizationId: 'org-1',
        memberId: 'm1',
        roleBeforeGrant: 'admin',
      },
    ]);
  });

  it('changes nothing on a repeat', () => {
    const granted = row({ role: 'admin', superadminGrant: true, roleBeforeGrant: 'manager' });

    expect(planGrants(['u1'], ['org-1'], [granted])).toEqual([]);
  });

  it('plans each super admin of a new organisation, the creator included', () => {
    expect(
      planGrants(['creator', 'other'], ['org-1'], [row({ userId: 'creator', role: 'admin' })]),
    ).toEqual([
      {
        type: 'grant',
        userId: 'creator',
        organizationId: 'org-1',
        memberId: 'm1',
        roleBeforeGrant: 'admin',
      },
      { type: 'add', userId: 'other', organizationId: 'org-1' },
    ]);
  });
});

describe('planRevocations', () => {
  it('restores the role a promoted member held', () => {
    const granted = row({ role: 'admin', superadminGrant: true, roleBeforeGrant: 'manager' });

    expect(planRevocations([granted])).toEqual([
      { type: 'restore', userId: 'u1', organizationId: 'org-1', memberId: 'm1', role: 'manager' },
    ]);
  });

  it('keeps an admin row that was an admin before the grant', () => {
    const granted = row({ role: 'admin', superadminGrant: true, roleBeforeGrant: 'admin' });

    expect(planRevocations([granted])).toEqual([
      { type: 'restore', userId: 'u1', organizationId: 'org-1', memberId: 'm1', role: 'admin' },
    ]);
  });

  it('deletes a row the grant created', () => {
    const granted = row({ role: 'admin', superadminGrant: true });

    expect(planRevocations([granted])).toEqual([
      { type: 'remove', userId: 'u1', organizationId: 'org-1', memberId: 'm1' },
    ]);
  });

  it('leaves an ordinary row alone', () => {
    expect(planRevocations([row()])).toEqual([]);
  });
});

describe('findPlatformRoleChange', () => {
  it.each([
    ['/admin/set-role', { userId: 'u1', role: 'superadmin' }, {}, 'superadmin'],
    ['/admin/update-user', { userId: 'u1', data: { role: 'user' } }, {}, 'user'],
    ['/admin/create-user', { role: ['superadmin'] }, { user: { id: 'u1' } }, ['superadmin']],
  ])('reads %s', (path, body, returned, role) => {
    expect(findPlatformRoleChange(path, body, returned)).toEqual({ userId: 'u1', role });
  });

  it('ignores a call that leaves the role alone', () => {
    expect(
      findPlatformRoleChange('/admin/update-user', { userId: 'u1', data: { name: 'x' } }, {}),
    ).toBeNull();
    expect(findPlatformRoleChange('/admin/ban-user', { userId: 'u1' }, {})).toBeNull();
  });
});
