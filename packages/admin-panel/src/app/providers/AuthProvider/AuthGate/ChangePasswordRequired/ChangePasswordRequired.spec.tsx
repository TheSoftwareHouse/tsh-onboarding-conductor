import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangePasswordRequired } from './ChangePasswordRequired';

const { mockedChangePassword, mockedSignOut, mockedToast } = vi.hoisted(() => ({
  mockedChangePassword: vi.fn(),
  mockedSignOut: vi.fn(),
  mockedToast: vi.fn(),
}));

vi.mock('@/services/auth/auth-client', () => ({
  authClient: { changePassword: mockedChangePassword, signOut: mockedSignOut },
}));

vi.mock('@/components/ui/Toast/toast-manager', () => ({ showSuccessToast: mockedToast }));

let queryClient: QueryClient;

function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ChangePasswordRequired />
    </QueryClientProvider>,
  );
}

async function fill(current: string, password: string, confirmation: string): Promise<void> {
  await userEvent.type(screen.getByLabelText(/^Current password/), current);
  await userEvent.type(screen.getByLabelText(/^New password/), password);
  await userEvent.type(screen.getByLabelText(/^Confirm password/), confirmation);
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient();
  mockedChangePassword.mockResolvedValue({ data: { token: null }, error: null });
});

afterEach(() => {
  cleanup();
});

describe('ChangePasswordRequired', () => {
  it('changes the password and re-reads the access, so the gate lets the operator in', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderScreen();

    await fill('seeded-password', 'own-password-1', 'own-password-1');

    await waitFor(() =>
      expect(mockedChangePassword).toHaveBeenCalledWith({
        currentPassword: 'seeded-password',
        newPassword: 'own-password-1',
      }),
    );
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['session'] }));
    expect(mockedToast).toHaveBeenCalledWith('Password changed');
  });

  it('refuses mismatching passwords', async () => {
    renderScreen();

    await fill('seeded-password', 'own-password-1', 'other-password');

    expect(await screen.findByText('The passwords do not match.')).toBeInTheDocument();
    expect(mockedChangePassword).not.toHaveBeenCalled();
  });

  it('refuses keeping the current password', async () => {
    renderScreen();

    await fill('seeded-password', 'seeded-password', 'seeded-password');

    expect(
      await screen.findByText('Choose a password different from the current one.'),
    ).toBeInTheDocument();
    expect(mockedChangePassword).not.toHaveBeenCalled();
  });

  it('shows the refusal better-auth answers, such as a wrong current password', async () => {
    mockedChangePassword.mockResolvedValue({ data: null, error: { message: 'Invalid password' } });
    renderScreen();

    await fill('wrong-password', 'own-password-1', 'own-password-1');

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid password');
  });

  it('lets the operator sign out instead', async () => {
    renderScreen();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(mockedSignOut).toHaveBeenCalledTimes(1);
  });
});
