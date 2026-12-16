import type { AdminPermission } from '../domain/admin-permissions';
import { AdminSessionVerifierUnavailableError } from '../admin-session-verifier.port';
import { BetterAuthSessionVerifier } from './better-auth-session.verifier';
import type { BetterAuthInstance } from './load-better-auth';

jest.mock('./load-better-auth', () => ({
  loadBetterAuth: async () => ({ fromNodeHeaders: () => new Headers() }),
}));

function createSut(hasPermission: jest.Mock) {
  const auth = { api: { hasPermission } } as unknown as BetterAuthInstance;

  return new BetterAuthSessionVerifier(auth);
}

describe('BetterAuthSessionVerifier.hasPermission', () => {
  it('asks better-auth about every resource in one body, so all of them must be granted', async () => {
    const hasPermission = jest.fn().mockResolvedValue({ success: true });
    const permissions: AdminPermission[] = [
      { resource: 'agreement', action: 'read' },
      { resource: 'workflow', action: 'read' },
    ];

    await expect(createSut(hasPermission).hasPermission({}, permissions)).resolves.toBe(true);

    expect(hasPermission).toHaveBeenCalledTimes(1);
    expect(hasPermission.mock.calls[0][0].body).toEqual({
      permissions: { agreement: ['read'], workflow: ['read'] },
    });
  });

  it('gathers two actions on one resource under that resource', async () => {
    const hasPermission = jest.fn().mockResolvedValue({ success: true });

    await createSut(hasPermission).hasPermission({}, [
      { resource: 'workflow', action: 'read' },
      { resource: 'workflow', action: 'write' },
    ]);

    expect(hasPermission.mock.calls[0][0].body).toEqual({
      permissions: { workflow: ['read', 'write'] },
    });
  });

  it('reports a refusal as not permitted', async () => {
    const hasPermission = jest.fn().mockResolvedValue({ success: false });

    await expect(
      createSut(hasPermission).hasPermission({}, [{ resource: 'workflow', action: 'read' }]),
    ).resolves.toBe(false);
  });

  it('reports a client refusal from better-auth as not permitted, not as an outage', async () => {
    const hasPermission = jest.fn().mockRejectedValue({ statusCode: 403 });

    await expect(
      createSut(hasPermission).hasPermission({}, [{ resource: 'workflow', action: 'read' }]),
    ).resolves.toBe(false);
  });

  it('reports a store failure as unavailable', async () => {
    const hasPermission = jest.fn().mockRejectedValue(new Error('db down'));

    await expect(
      createSut(hasPermission).hasPermission({}, [{ resource: 'workflow', action: 'read' }]),
    ).rejects.toBeInstanceOf(AdminSessionVerifierUnavailableError);
  });
});

describe('BetterAuthSessionVerifier.resolve', () => {
  const resolve = (user: Record<string, unknown>) =>
    new BetterAuthSessionVerifier({
      api: {
        getSession: jest.fn().mockResolvedValue({
          user: { id: 'user-1', email: 'anna@tsh.io', role: 'superadmin', ...user },
          session: { activeOrganizationId: 'org-1' },
        }),
      },
    } as unknown as BetterAuthInstance).resolve({});

  it('carries the first-sign-in flag', async () => {
    await expect(resolve({ mustChangePassword: true })).resolves.toEqual({
      userId: 'user-1',
      email: 'anna@tsh.io',
      platformRole: 'superadmin',
      activeOrganizationId: 'org-1',
      passwordChangeRequired: true,
    });
  });

  it.each([false, null, undefined])('reads %p as no change due', async (flag) => {
    await expect(resolve({ mustChangePassword: flag })).resolves.toMatchObject({
      passwordChangeRequired: false,
    });
  });
});
