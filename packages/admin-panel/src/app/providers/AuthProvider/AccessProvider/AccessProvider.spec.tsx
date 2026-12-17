import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSession } from '@/api/session/session';
import { useAccess, type Access } from '@/lib/use-access';
import { AccessProvider } from './AccessProvider';

const { mockedIsAuthEnabled, mockedUseSession } = vi.hoisted(() => ({
  mockedIsAuthEnabled: vi.fn<() => boolean>(),
  mockedUseSession: vi.fn(),
}));

vi.mock('@/services/auth/auth-config', () => ({ isAuthEnabled: mockedIsAuthEnabled }));
vi.mock('@/services/auth/auth-client', () => ({
  authClient: { useSession: mockedUseSession },
}));

const MEMBER_PERMISSIONS = [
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
];

function buildSession(overrides: Partial<AdminSession>): AdminSession {
  return {
    userId: 'user-1',
    email: 'anna@tsh.io',
    platformRole: null,
    organizationId: 'org-1',
    organizationRole: 'manager',
    permissions: MEMBER_PERMISSIONS,
    passwordChangeRequired: false,
    ...overrides,
  };
}

function renderAccess(access?: AdminSession): Access {
  let captured: Access | undefined;

  function Probe() {
    captured = useAccess();
    return null;
  }

  render(
    <AccessProvider access={access}>
      <Probe />
    </AccessProvider>,
  );

  if (!captured) {
    throw new Error('Probe did not render.');
  }

  return captured;
}

beforeEach(() => {
  mockedIsAuthEnabled.mockReturnValue(true);
  mockedUseSession.mockReturnValue({ data: { user: { role: 'user' } } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AccessProvider', () => {
  it('lets a superadmin use any engine statement though their organization role holds none', () => {
    mockedUseSession.mockReturnValue({ data: { user: { role: 'superadmin' } } });

    const access = renderAccess(
      buildSession({ platformRole: 'superadmin', organizationRole: null, permissions: [] }),
    );

    expect(access.can('connector:write')).toBe(true);
    expect(access.can('audit:read')).toBe(true);
    expect(access.isSuperadmin).toBe(true);
  });

  it('keeps a superadmin who is a plain member out of inviting, which better-auth refuses them', () => {
    mockedUseSession.mockReturnValue({ data: { user: { role: 'superadmin' } } });

    const access = renderAccess(buildSession({ platformRole: 'superadmin' }));

    expect(access.canInOrganization('invitation:create')).toBe(false);
    expect(access.can('connector:read')).toBe(true);
  });

  it('lets a member publish workflows but not read connectors', () => {
    const access = renderAccess(buildSession({}));

    expect(access.can('workflow:publish')).toBe(true);
    expect(access.can('connector:read')).toBe(false);
    expect(access.canInOrganization('member:update')).toBe(false);
    expect(access.isSuperadmin).toBe(false);
    expect(access.organizationRole).toBe('manager');
  });

  it('allows an admin every organization statement the engine listed', () => {
    const access = renderAccess(
      buildSession({
        organizationRole: 'admin',
        permissions: ['invitation:create', 'member:update'],
      }),
    );

    expect(access.canInOrganization('invitation:create')).toBe(true);
    expect(access.canInOrganization('member:delete')).toBe(false);
  });

  it('allows every engine statement but not superadmin or organization ones with sign-in off', () => {
    mockedIsAuthEnabled.mockReturnValue(false);

    const access = renderAccess();

    expect(access.can('encryption:write')).toBe(true);
    expect(access.canInOrganization('member:delete')).toBe(false);
    expect(access.isSuperadmin).toBe(false);
    expect(mockedUseSession).not.toHaveBeenCalled();
  });
});
