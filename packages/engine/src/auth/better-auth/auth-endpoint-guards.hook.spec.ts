import {
  EndpointGuardRefusal,
  findEndpointGuardRefusal,
  type EndpointGuardLookups,
} from './auth-endpoint-guards.hook';

const lookups = (overrides: Partial<EndpointGuardLookups> = {}): EndpointGuardLookups => ({
  findUser: jest.fn().mockResolvedValue({ role: 'superadmin', banned: false }),
  countActiveSuperadminsExcept: jest.fn().mockResolvedValue(0),
  isGrantedMember: jest.fn().mockResolvedValue(false),
  findCaller: jest.fn().mockResolvedValue({
    userId: 'caller',
    activeOrganizationId: 'org-1',
    mustChangePassword: false,
  }),
  ...overrides,
});

const mustChange = () =>
  lookups({
    findCaller: jest.fn().mockResolvedValue({
      userId: 'caller',
      activeOrganizationId: 'org-1',
      mustChangePassword: true,
    }),
  });

describe('findEndpointGuardRefusal', () => {
  describe('a caller who must still change their password', () => {
    it.each([
      ['/admin/create-user', {}],
      ['/admin/set-role', { userId: 'u2', role: 'superadmin' }],
      ['/organization/invite-member', {}],
      ['/two-factor/enable', undefined],
    ])('refuses %s', async (path, body) => {
      await expect(findEndpointGuardRefusal(path, body, mustChange())).resolves.toBe(
        EndpointGuardRefusal.PASSWORD_CHANGE_REQUIRED,
      );
    });

    it.each(['/get-session', '/change-password', '/sign-out'])('lets %s through', async (path) => {
      await expect(findEndpointGuardRefusal(path, {}, mustChange())).resolves.toBeNull();
    });

    it('lets a call with no session through', async () => {
      await expect(
        findEndpointGuardRefusal(
          '/sign-in/email',
          {},
          lookups({ findCaller: jest.fn().mockResolvedValue(null) }),
        ),
      ).resolves.toBeNull();
    });
  });

  describe('password unchanged', () => {
    it.each([
      ['a flagged caller', mustChange],
      ['any caller', lookups],
    ])('refuses a change to the same password for %s', async (_, make) => {
      await expect(
        findEndpointGuardRefusal(
          '/change-password',
          { currentPassword: 'same-pass-123', newPassword: 'same-pass-123' },
          make(),
        ),
      ).resolves.toBe(EndpointGuardRefusal.PASSWORD_UNCHANGED);
    });

    it('lets a change to a different password through', async () => {
      await expect(
        findEndpointGuardRefusal(
          '/change-password',
          { currentPassword: 'old-pass-123', newPassword: 'new-pass-123' },
          mustChange(),
        ),
      ).resolves.toBeNull();
    });
  });

  describe('last superadmin', () => {
    it.each([
      ['/admin/set-role', { userId: 'u2', role: 'user' }],
      ['/admin/ban-user', { userId: 'u2' }],
      ['/admin/remove-user', { userId: 'u2' }],
    ])('refuses %s on the last superadmin', async (path, body) => {
      await expect(findEndpointGuardRefusal(path, body, lookups())).resolves.toBe(
        EndpointGuardRefusal.LAST_SUPERADMIN,
      );
    });

    it.each([
      ['/admin/set-role', { userId: 'u2', role: 'user' }],
      ['/admin/ban-user', { userId: 'u2' }],
      ['/admin/remove-user', { userId: 'u2' }],
    ])('allows %s when another superadmin remains', async (path, body) => {
      await expect(
        findEndpointGuardRefusal(
          path,
          body,
          lookups({ countActiveSuperadminsExcept: jest.fn().mockResolvedValue(1) }),
        ),
      ).resolves.toBeNull();
    });

    it.each([
      ['demoting', { userId: 'u2', data: { role: 'user' } }],
      ['banning', { userId: 'u2', data: { banned: true } }],
    ])('refuses /admin/update-user %s the last superadmin', async (_label, body) => {
      await expect(findEndpointGuardRefusal('/admin/update-user', body, lookups())).resolves.toBe(
        EndpointGuardRefusal.LAST_SUPERADMIN,
      );
    });

    it.each([
      ['a name change', { userId: 'u2', data: { name: 'New' } }],
      ['keeping superadmin', { userId: 'u2', data: { role: 'user,superadmin' } }],
      ['unbanning', { userId: 'u2', data: { banned: false } }],
    ])('allows /admin/update-user %s', async (_label, body) => {
      const l = lookups();

      await expect(findEndpointGuardRefusal('/admin/update-user', body, l)).resolves.toBeNull();
      expect(l.findUser).not.toHaveBeenCalled();
    });

    it('allows a set-role that keeps superadmin', async () => {
      await expect(
        findEndpointGuardRefusal(
          '/admin/set-role',
          { userId: 'u2', role: ['superadmin', 'user'] },
          lookups(),
        ),
      ).resolves.toBeNull();
    });

    it.each([
      ['a user who is not a superadmin', { role: 'user', banned: false }],
      ['an already banned superadmin', { role: 'superadmin', banned: true }],
      ['an unknown user', null],
    ])('allows touching %s', async (_label, user) => {
      await expect(
        findEndpointGuardRefusal(
          '/admin/ban-user',
          { userId: 'u2' },
          lookups({ findUser: jest.fn().mockResolvedValue(user) }),
        ),
      ).resolves.toBeNull();
    });
  });

  describe('super admin membership', () => {
    const granted = (isGrantedMember = jest.fn().mockResolvedValue(true)) =>
      lookups({ isGrantedMember });

    it('refuses a role change on a granted row', async () => {
      const sut = granted();

      await expect(
        findEndpointGuardRefusal(
          '/organization/update-member-role',
          { memberId: 'm1', role: 'manager' },
          sut,
        ),
      ).resolves.toBe(EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP);
      expect(sut.isGrantedMember).toHaveBeenCalledWith({ memberId: 'm1' });
    });

    it('refuses a removal by member id on a granted row', async () => {
      const sut = granted();

      await expect(
        findEndpointGuardRefusal('/organization/remove-member', { memberIdOrEmail: 'm1' }, sut),
      ).resolves.toBe(EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP);
      expect(sut.isGrantedMember).toHaveBeenCalledWith({ memberId: 'm1' });
    });

    it("resolves a removal by email in the named organisation, else the caller's active one", async () => {
      const sut = granted();

      await findEndpointGuardRefusal(
        '/organization/remove-member',
        { memberIdOrEmail: 'a@example.com', organizationId: 'org-9' },
        sut,
      );
      await findEndpointGuardRefusal(
        '/organization/remove-member',
        { memberIdOrEmail: 'a@example.com' },
        sut,
      );

      expect(sut.isGrantedMember).toHaveBeenNthCalledWith(1, {
        organizationId: 'org-9',
        email: 'a@example.com',
      });
      expect(sut.isGrantedMember).toHaveBeenNthCalledWith(2, {
        organizationId: 'org-1',
        email: 'a@example.com',
      });
    });

    it.each([
      ['an empty', ''],
      ['a missing', undefined],
    ])(
      'falls back to the active organisation for %s organizationId, as better-auth does',
      async (_label, organizationId) => {
        const sut = granted();

        await expect(
          findEndpointGuardRefusal(
            '/organization/remove-member',
            { memberIdOrEmail: 'a@example.com', organizationId },
            sut,
          ),
        ).resolves.toBe(EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP);
        expect(sut.isGrantedMember).toHaveBeenCalledWith({
          organizationId: 'org-1',
          email: 'a@example.com',
        });
      },
    );

    it('refuses leaving when the caller holds a granted row', async () => {
      const sut = granted();

      await expect(
        findEndpointGuardRefusal('/organization/leave', { organizationId: 'org-1' }, sut),
      ).resolves.toBe(EndpointGuardRefusal.SUPERADMIN_MEMBERSHIP);
      expect(sut.isGrantedMember).toHaveBeenCalledWith({
        organizationId: 'org-1',
        userId: 'caller',
      });
    });

    it.each([
      ['/organization/update-member-role', { memberId: 'm1', role: 'manager' }],
      ['/organization/remove-member', { memberIdOrEmail: 'm1' }],
      ['/organization/remove-member', { memberIdOrEmail: 'a@example.com' }],
      ['/organization/leave', { organizationId: 'org-1' }],
    ])('lets %s through on an ordinary member', async (path, body) => {
      await expect(findEndpointGuardRefusal(path, body, lookups())).resolves.toBeNull();
    });
  });
});
