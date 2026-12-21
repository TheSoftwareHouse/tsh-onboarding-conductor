import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSession } from '@/api/session/session';
import { AccessProvider } from '../providers/AuthProvider/AccessProvider/AccessProvider';
import { AppSidebar } from './AppSidebar';

const { mockedUseSession } = vi.hoisted(() => ({ mockedUseSession: vi.fn() }));

vi.mock('@/services/auth/auth-config', () => ({ isAuthEnabled: () => true }));
vi.mock('@/services/auth/auth-client', () => ({ authClient: { useSession: mockedUseSession } }));
vi.mock('./SessionBar/SessionBar', () => ({ SessionBar: () => null }));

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

const OWNER_PERMISSIONS = [
  ...MEMBER_PERMISSIONS,
  'connector:read',
  'connector:write',
  'encryption:read',
  'encryption:write',
  'audit:read',
];

function renderSidebar(role: 'user' | 'superadmin', access: Partial<AdminSession>) {
  mockedUseSession.mockReturnValue({ data: { user: { role } } });

  render(
    <MemoryRouter>
      <AccessProvider
        access={{
          userId: 'user-1',
          email: 'anna@tsh.io',
          platformRole: role === 'superadmin' ? 'superadmin' : null,
          organizationId: 'org-1',
          organizationRole: 'manager',
          permissions: [],
          passwordChangeRequired: false,
          ...access,
        }}
      >
        <AppSidebar rememberedSearch={{}} />
      </AccessProvider>
    </MemoryRouter>,
  );

  return within(screen.getByRole('navigation', { name: 'Sections' }));
}

function listedLinks(nav: ReturnType<typeof renderSidebar>): string[] {
  return nav.queryAllByRole('link').map((link) => link.textContent ?? '');
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('AppSidebar', () => {
  it('lists only Onboardings, Customers, Workflows, Agreements, Organization and Account for a member', () => {
    const nav = renderSidebar('user', { permissions: MEMBER_PERMISSIONS });

    expect(listedLinks(nav)).toEqual([
      'Onboardings',
      'Customers',
      'Workflows',
      'Agreements',
      'Organization',
      'Account',
    ]);
  });

  it('lists every section except Users and Organizations for an admin', () => {
    const nav = renderSidebar('user', {
      organizationRole: 'admin',
      permissions: OWNER_PERMISSIONS,
    });

    expect(listedLinks(nav)).toEqual([
      'Onboardings',
      'Customers',
      'Logs',
      'Workflows',
      'Agreements',
      'Connectors',
      'Encryption',
      'Organization',
      'Account',
    ]);
  });

  it('lists every section for a superadmin with no organization', () => {
    const nav = renderSidebar('superadmin', { organizationRole: null, organizationId: null });

    expect(listedLinks(nav)).toEqual([
      'Onboardings',
      'Customers',
      'Logs',
      'Workflows',
      'Agreements',
      'Connectors',
      'Encryption',
      'Organization',
      'Undelivered notifications',
      'Users',
      'Organizations',
      'Account',
    ]);
  });

  it('renders no heading for a group left with no section', () => {
    const nav = renderSidebar('user', { permissions: ['workflow:read'] });

    expect(nav.queryByText('Monitor')).not.toBeInTheDocument();
    expect(nav.getByText('Build')).toBeInTheDocument();
  });
});
