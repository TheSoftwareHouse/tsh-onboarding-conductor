import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resendAllUndeliveredNotifications } from '@/api/notifications/notifications';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ResendAllDialog } from './ResendAllDialog';

vi.mock('@/api/notifications/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/notifications/notifications')>()),
  resendAllUndeliveredNotifications: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const onClose = vi.fn();

function renderDialog(open = true, count = 3) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ResendAllDialog open={open} count={count} onClose={onClose} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('ResendAllDialog', () => {
  it('stays closed until opened', () => {
    renderDialog(false);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('names how many notifications it will try', () => {
    renderDialog();

    expect(screen.getByRole('dialog')).toHaveTextContent('each of the 3 undelivered notifications');
  });

  it('names the cap when more are undelivered than one run attempts', () => {
    renderDialog(true, 250);

    expect(screen.getByRole('dialog')).toHaveTextContent(
      'each of the 100 most recent of the 250 undelivered notifications',
    );
  });

  it('resends on confirmation, reports "N of M delivered" and closes', async () => {
    vi.mocked(resendAllUndeliveredNotifications).mockResolvedValue({
      attempted: 3,
      delivered: 3,
      stillUndelivered: [],
    });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Resend all' }));

    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('3 of 3 delivered'));
    expect(onClose).toHaveBeenCalled();
  });

  it('reports a partial result as an error toast, since some stay on the list', async () => {
    vi.mocked(resendAllUndeliveredNotifications).mockResolvedValue({
      attempted: 3,
      delivered: 2,
      stillUndelivered: [],
    });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Resend all' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith(
        '2 of 3 delivered',
        'The rest stay on the list.',
      ),
    );
    expect(mockedSuccessToast).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('reports a failed request as a toast and stays open', async () => {
    vi.mocked(resendAllUndeliveredNotifications).mockRejectedValue(new Error('boom'));
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Resend all' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Notifications not resent', 'boom'),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Cancel without resending', async () => {
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(resendAllUndeliveredNotifications).not.toHaveBeenCalled();
  });
});
