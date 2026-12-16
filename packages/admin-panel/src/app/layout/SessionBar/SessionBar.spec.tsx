import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSession } from '@/api/session/session';
import { AccessProvider } from '../../providers/AuthProvider/AccessProvider/AccessProvider';
import { SessionBar } from './SessionBar';

const { mockedIsAuthEnabled, mockedUseSession, mockedSignOut } = vi.hoisted(() => ({
  mockedIsAuthEnabled: vi.fn<() => boolean>(),
  mockedUseSession: vi.fn(),
  mockedSignOut: vi.fn(),
}));

vi.mock('@/services/auth/auth-config', () => ({
  isAuthEnabled: mockedIsAuthEnabled,
}));

vi.mock('./OrganizationSwitcher/OrganizationSwitcher', () => ({
  OrganizationSwitcher: () => <div>organization switcher</div>,
}));

vi.mock('@/services/auth/auth-client', () => ({
  authClient: { useSession: mockedUseSession, signOut: mockedSignOut },
}));

const MEMBER_ACCESS: AdminSession = {
  userId: 'user-1',
  email: 'anna@tsh.io',
  platformRole: null,
  organizationId: 'org-1',
  organizationRole: 'manager',
  permissions: [],
  passwordChangeRequired: false,
};

function renderBar(access: Partial<AdminSession> = {}) {
  return render(
    <AccessProvider access={{ ...MEMBER_ACCESS, ...access }}>
      <SessionBar />
    </AccessProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedIsAuthEnabled.mockReturnValue(true);
  mockedSignOut.mockResolvedValue({});
  mockedUseSession.mockReturnValue({
    data: { user: { name: 'Anna Kowalska', email: 'anna@tsh.io' } },
  });
});

afterEach(() => {
  cleanup();
});

describe('SessionBar', () => {
  it('renders nothing when sign-in is switched off, so local work shows no session chrome', () => {
    mockedIsAuthEnabled.mockReturnValue(false);

    const { container } = renderBar();

    expect(container).toBeEmptyDOMElement();
    expect(mockedUseSession).not.toHaveBeenCalled();
  });

  it('renders nothing without a session', () => {
    mockedUseSession.mockReturnValue({ data: null });

    const { container } = renderBar();

    expect(container).toBeEmptyDOMElement();
  });

  it('shows the signed-in operator name and their initials', () => {
    renderBar();

    expect(screen.getByText('Anna Kowalska')).toBeInTheDocument();
    expect(screen.getByText('AK')).toBeInTheDocument();
  });

  it('falls back to the email, and derives the initials from it, when the user has no display name', () => {
    mockedUseSession.mockReturnValue({ data: { user: { name: '', email: 'anna@tsh.io' } } });

    renderBar();

    expect(screen.getByText('anna@tsh.io')).toBeInTheDocument();
    expect(screen.getByText('AT')).toBeInTheDocument();
  });

  it('labels a member "Manager"', () => {
    renderBar();

    expect(screen.getByText('Manager')).toBeInTheDocument();
  });

  it('labels an admin "Admin"', () => {
    renderBar({ organizationRole: 'admin' });
    expect(screen.getByText('Admin')).toBeInTheDocument();
  });

  it('labels a superadmin "Super admin" over any organization role', () => {
    mockedUseSession.mockReturnValue({
      data: { user: { name: 'Anna Kowalska', email: 'anna@tsh.io', role: 'superadmin' } },
    });

    renderBar({ platformRole: 'superadmin' });

    expect(screen.getByText('Super admin')).toBeInTheDocument();
    expect(screen.queryByText('Manager')).not.toBeInTheDocument();
  });

  it('shows no role label for an operator with neither role', () => {
    renderBar({ organizationRole: null, organizationId: null });

    for (const label of ['Owner', 'Admin', 'Manager', 'Super admin']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
  });

  it('mounts the organization switcher', () => {
    renderBar();

    expect(screen.getByText('organization switcher')).toBeInTheDocument();
  });

  it('signs out from the button', async () => {
    renderBar();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(mockedSignOut).toHaveBeenCalledTimes(1);
  });
});
