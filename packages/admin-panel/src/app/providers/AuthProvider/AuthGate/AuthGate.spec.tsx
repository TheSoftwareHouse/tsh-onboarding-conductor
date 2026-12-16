import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSession } from '@/api/session/session';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { ApiError } from '@/services/api/api-error';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { refreshAccess } from '../AccessProvider/refresh-access';
import { AuthGate } from './AuthGate';

const { mockedIsAuthEnabled, mockedUseSession, mockedSignInEmail, mockedFetchAdminSession } =
  vi.hoisted(() => ({
    mockedIsAuthEnabled: vi.fn<() => boolean>(),
    mockedUseSession: vi.fn(),
    mockedSignInEmail: vi.fn(),
    mockedFetchAdminSession: vi.fn<() => Promise<AdminSession>>(),
  }));

vi.mock('@/api/session/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/session/session')>()),
  fetchAdminSession: mockedFetchAdminSession,
}));

vi.mock('@/services/auth/auth-config', () => ({
  isAuthEnabled: mockedIsAuthEnabled,
  isMicrosoftSignInEnabled: () => false,
}));

vi.mock('@/services/auth/auth-client', () => ({
  authClient: {
    useSession: mockedUseSession,
    signIn: { social: vi.fn(), email: mockedSignInEmail },
    twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() },
    resetPassword: vi.fn(),
    changePassword: vi.fn(),
    signOut: vi.fn(),
  },
}));

const MEMBER_ACCESS: AdminSession = {
  userId: 'user-1',
  email: 'anna@tsh.io',
  platformRole: null,
  organizationId: 'org-1',
  organizationRole: 'manager',
  permissions: ['workflow:read'],
  passwordChangeRequired: false,
};

let queryClient: QueryClient;

function gateElement() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthGate>
        <p>admin table</p>
      </AuthGate>
    </QueryClientProvider>
  );
}

function renderGate() {
  return render(gateElement());
}

async function failQueryWith(error: ApiError): Promise<void> {
  await act(async () => {
    await queryClient
      .fetchQuery({
        queryKey: ['probe'],
        queryFn: () => Promise.reject(error),
        retry: false,
      })
      .catch(() => undefined);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockedIsAuthEnabled.mockReturnValue(true);
  mockedFetchAdminSession.mockResolvedValue(MEMBER_ACCESS);
  mockedUseSession.mockReturnValue({ data: { user: { email: 'anna@tsh.io' } }, isPending: false });
});

afterEach(() => {
  cleanup();
  window.history.pushState({}, '', '/');
});

describe('AuthGate', () => {
  it('renders the panel untouched when sign-in is switched off', () => {
    mockedIsAuthEnabled.mockReturnValue(false);

    renderGate();

    expect(screen.getByText('admin table')).toBeInTheDocument();
    expect(mockedUseSession).not.toHaveBeenCalled();
    expect(mockedFetchAdminSession).not.toHaveBeenCalled();
  });

  it('renders the panel for a signed-in operator', async () => {
    renderGate();

    expect(await screen.findByText('admin table')).toBeInTheDocument();
  });

  it('keeps the shell away until the access request has answered too', async () => {
    let answer: (access: AdminSession) => void = () => undefined;
    mockedFetchAdminSession.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    renderGate();

    expect(screen.getByText(/Signing in/)).toBeInTheDocument();
    expect(screen.queryByText('admin table')).not.toBeInTheDocument();

    await act(async () => answer(MEMBER_ACCESS));

    expect(await screen.findByText('admin table')).toBeInTheDocument();
  });

  it('asks for the access once per session, however often the gate renders', async () => {
    const { rerender } = renderGate();
    await screen.findByText('admin table');

    rerender(gateElement());
    rerender(gateElement());

    expect(mockedFetchAdminSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the shell mounted while the access is re-read after a role or organization change', async () => {
    renderGate();
    await screen.findByText('admin table');
    mockedFetchAdminSession.mockReturnValue(new Promise(() => undefined));

    // What SessionCacheGuard does when the session signal fires.
    await act(async () => {
      void queryClient.resetQueries();
    });

    await vi.waitFor(() => expect(mockedFetchAdminSession).toHaveBeenCalledTimes(2));
    expect(screen.getByText('admin table')).toBeInTheDocument();
    expect(screen.queryByText(/Signing in/)).not.toBeInTheDocument();
  });

  it('offers a retry when the access cannot be read, instead of an empty shell', async () => {
    mockedFetchAdminSession.mockRejectedValue(new ApiError('Engine down', { status: 500 }));

    renderGate();

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('admin table')).not.toBeInTheDocument();
  });

  it('holds an operator who must change their password on that screen, without the panel', async () => {
    mockedFetchAdminSession.mockResolvedValue({ ...MEMBER_ACCESS, passwordChangeRequired: true });

    renderGate();

    expect(
      await screen.findByRole('heading', { name: 'Change your password' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('admin table')).not.toBeInTheDocument();
  });

  it('shows progress while the session is loading', () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: true });

    renderGate();

    expect(screen.getByText(/Signing in/)).toBeInTheDocument();
    expect(screen.queryByText('admin table')).not.toBeInTheDocument();
  });

  it('shows the sign-in page without a session, hiding the panel', () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: false });

    renderGate();

    expect(screen.getByRole('heading', { name: 'Admin onboardings' })).toBeInTheDocument();
    expect(screen.queryByText('admin table')).not.toBeInTheDocument();
  });

  it('shows the reset-password page without a session on the mailed link', () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: false });
    window.history.pushState({}, '', '/reset-password?token=tok-1');

    renderGate();

    expect(screen.getByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(mockedUseSession).not.toHaveBeenCalled();
  });

  it('shows the TOTP challenge after the sign-in answers twoFactorRedirect', async () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: false });
    mockedSignInEmail.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    const { default: userEvent } = await import('@testing-library/user-event');

    renderGate();
    await userEvent.type(screen.getByLabelText(/^Email/), 'anna@tsh.io');
    await userEvent.type(screen.getByLabelText(/^Password/), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(
      await screen.findByRole('heading', { name: 'Two-factor verification' }),
    ).toBeInTheDocument();
  });

  it('lets a credential sign-in without 2FA straight into the panel, since 2FA is opt-in', async () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: false });
    // A successful sign-in leaves a session behind; the gate then reads it on the next render.
    mockedSignInEmail.mockImplementation(() => {
      mockedUseSession.mockReturnValue({
        data: { user: { email: 'anna@tsh.io' } },
        isPending: false,
      });
      return Promise.resolve({ data: { user: { twoFactorEnabled: false } }, error: null });
    });
    const { default: userEvent } = await import('@testing-library/user-event');

    const { rerender } = renderGate();
    await userEvent.type(screen.getByLabelText(/^Email/), 'anna@tsh.io');
    await userEvent.type(screen.getByLabelText(/^Password/), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(mockedSignInEmail).toHaveBeenCalled());
    // better-auth's session atom re-renders the gate once the sign-in lands; the mock cannot.
    rerender(gateElement());

    expect(await screen.findByText('admin table')).toBeInTheDocument();
  });

  it('keeps the panel on a 403, which the page reports itself', async () => {
    renderGate();
    await screen.findByText('admin table');

    await failQueryWith(
      new ApiError('Missing permission', { status: 403, code: 'ADMIN_PERMISSION_MISSING' }),
    );

    expect(screen.getByText('admin table')).toBeInTheDocument();
  });

  describe('after a missing permission', () => {
    const missing = () =>
      new ApiError('Missing permission', { status: 403, code: 'ADMIN_PERMISSION_MISSING' });

    beforeEach(() => {
      queryClient = createQueryClient({ onPermissionMissing: refreshAccess });
    });

    function renderGated() {
      return render(
        <QueryClientProvider client={queryClient}>
          <AuthGate>
            <p>admin table</p>
            <PermissionGate requires="connector:read" fallback="hidden">
              <p>connectors</p>
            </PermissionGate>
          </AuthGate>
        </QueryClientProvider>,
      );
    }

    it('re-reads the access and shows what the changed role now allows', async () => {
      renderGated();
      await screen.findByText('admin table');
      expect(screen.queryByText('connectors')).not.toBeInTheDocument();
      mockedFetchAdminSession.mockResolvedValue({
        ...MEMBER_ACCESS,
        organizationRole: 'admin',
        permissions: ['workflow:read', 'connector:read'],
      });

      await failQueryWith(missing());

      expect(await screen.findByText('connectors')).toBeInTheDocument();
      expect(mockedFetchAdminSession).toHaveBeenCalledTimes(2);
    });

    it('reads once for a burst of refusals and stops when nothing changed', async () => {
      renderGated();
      await screen.findByText('admin table');

      await act(async () => {
        await Promise.all(
          ['a', 'b', 'c'].map((key) =>
            queryClient
              .fetchQuery({ queryKey: [key], queryFn: () => Promise.reject(missing()) })
              .catch(() => undefined),
          ),
        );
      });
      await vi.waitFor(() => expect(mockedFetchAdminSession).toHaveBeenCalledTimes(2));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

      expect(mockedFetchAdminSession).toHaveBeenCalledTimes(2);
      expect(screen.getByText('admin table')).toBeInTheDocument();
    });
  });

  it('keeps the TOTP challenge mounted while the session refetches after sign-in', async () => {
    mockedUseSession.mockReturnValue({ data: null, isPending: false });
    mockedSignInEmail.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    const { default: userEvent } = await import('@testing-library/user-event');

    const { rerender } = renderGate();
    await userEvent.type(screen.getByLabelText(/^Email/), 'anna@tsh.io');
    await userEvent.type(screen.getByLabelText(/^Password/), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.type(await screen.findByLabelText(/^Authenticator code/), '123');

    mockedUseSession.mockReturnValue({ data: null, isPending: true });
    rerender(gateElement());

    expect(screen.queryByText(/Signing in/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Authenticator code/)).toHaveValue('123');
  });
});
