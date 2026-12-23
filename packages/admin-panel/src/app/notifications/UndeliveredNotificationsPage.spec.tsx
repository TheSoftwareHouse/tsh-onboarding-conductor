import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchUndeliveredNotifications,
  resendAllUndeliveredNotifications,
  resendUndeliveredNotification,
  type UndeliveredNotification,
} from '@/api/notifications/notifications';
import type { EnginePermission } from '@/api/session/session';
import { ApiError } from '@/services/api/api-error';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { UndeliveredNotificationsPage } from './UndeliveredNotificationsPage';

vi.mock('@/api/notifications/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/notifications/notifications')>()),
  fetchUndeliveredNotifications: vi.fn(),
  resendUndeliveredNotification: vi.fn(),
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

function notification(eventId: string, onboardingId: string): UndeliveredNotification {
  return {
    eventId,
    type: 'onboarding.state_changed',
    record: { type: 'onboarding', id: onboardingId },
    reason: 'delivery_failed',
    lastAttemptedAt: '2026-12-21T10:00:00.000Z',
    attempts: 5,
  };
}

const FIRST = notification('evt-1', 'ob-1');
const SECOND = notification('evt-2', 'ob-2');

function pageOf(records: UndeliveredNotification[]) {
  return {
    records,
    pagination: { page: 1, limit: 100, total: records.length, totalPages: records.length ? 1 : 0 },
  };
}

function accessWith(held: EnginePermission[]): Access {
  return {
    can: (permission) => held.includes(permission),
    canInOrganization: () => false,
    isSuperadmin: false,
    organizationRole: 'admin',
    platformRole: null,
  };
}

function renderPage(access: Access = accessWith(['notification:read', 'notification:resend'])) {
  render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <UndeliveredNotificationsPage eyebrow="Admin" title="Undelivered notifications" />
        </MemoryRouter>
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchUndeliveredNotifications).mockResolvedValue(pageOf([FIRST, SECOND]));
});

afterEach(() => {
  cleanup();
});

describe('UndeliveredNotificationsPage', () => {
  it('is denied without notification:read and fires no request', () => {
    renderPage(accessWith([]));

    expect(screen.getByText('No access to undelivered notifications')).toBeInTheDocument();
    expect(fetchUndeliveredNotifications).not.toHaveBeenCalled();
  });

  it('lists each notification with its event ID, type and a link to its onboarding', async () => {
    renderPage();

    expect(await screen.findByText('evt-1')).toBeInTheDocument();
    expect(screen.getByText('evt-2')).toBeInTheDocument();
    expect(screen.getAllByText('onboarding.state_changed')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'ob-1' })).toHaveAttribute('href', '/onboardings/ob-1');
    expect(fetchUndeliveredNotifications).toHaveBeenCalledWith({ page: 1, limit: 100 });
  });

  it('shows an unsent business notification as "No address set", with its id unlinked', async () => {
    vi.mocked(fetchUndeliveredNotifications).mockResolvedValue(
      pageOf([
        {
          ...FIRST,
          eventId: 'evt-3',
          type: 'business.stakeholders_updated',
          record: { type: 'business', id: 'biz-1' },
          reason: 'no_address',
          lastAttemptedAt: null,
          attempts: 0,
        },
      ]),
    );
    renderPage();

    expect(await screen.findByText('evt-3')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Record' })).toBeInTheDocument();
    expect(screen.getByText('biz-1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'biz-1' })).not.toBeInTheDocument();
    expect(screen.getByText('No address set')).toBeInTheDocument();
  });

  it('explains a resend refused for want of a general notification address', async () => {
    vi.mocked(resendUndeliveredNotification).mockRejectedValue(
      new ApiError('No general notification address is set.', {
        status: 409,
        code: 'NOTIFICATION_ADDRESS_NOT_SET',
      }),
    );
    renderPage();
    await screen.findByText('evt-1');

    await userEvent.click(screen.getByRole('button', { name: 'Resend evt-1' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith(
        'Notification not resent',
        'No general notification address is set.',
      ),
    );
  });

  it('hides Resend and Resend all without notification:resend', async () => {
    renderPage(accessWith(['notification:read']));

    expect(await screen.findByText('evt-1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Resend/ })).not.toBeInTheDocument();
  });

  it('shows the empty state, and no Resend all, when nothing is undelivered', async () => {
    vi.mocked(fetchUndeliveredNotifications).mockResolvedValue(pageOf([]));
    renderPage();

    expect(await screen.findByText('No undelivered notifications')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend all' })).not.toBeInTheDocument();
  });

  it('resends one notification, reports it and refreshes the list', async () => {
    vi.mocked(resendUndeliveredNotification).mockResolvedValue({
      eventId: 'evt-1',
      delivered: true,
      lastAttemptedAt: '2026-12-21T11:00:00.000Z',
    });
    renderPage();
    await screen.findByText('evt-1');
    vi.mocked(fetchUndeliveredNotifications).mockResolvedValue(pageOf([SECOND]));

    await userEvent.click(screen.getByRole('button', { name: 'Resend evt-1' }));

    await waitFor(() => expect(resendUndeliveredNotification).toHaveBeenCalledWith('evt-1'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('Notification delivered'));
    await waitFor(() => expect(screen.queryByText('evt-1')).not.toBeInTheDocument());
    expect(fetchUndeliveredNotifications).toHaveBeenCalledTimes(2);
  });

  it('reports a failed attempt as an error toast and keeps the notification listed', async () => {
    vi.mocked(resendUndeliveredNotification).mockResolvedValue({
      eventId: 'evt-1',
      delivered: false,
      lastAttemptedAt: '2026-12-21T11:00:00.000Z',
    });
    renderPage();
    await screen.findByText('evt-1');

    await userEvent.click(screen.getByRole('button', { name: 'Resend evt-1' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith(
        'Notification not delivered',
        'It stays on the list.',
      ),
    );
    expect(screen.getByText('evt-1')).toBeInTheDocument();
  });

  it('asks for confirmation before resending all, then reports "N of M delivered" and refreshes', async () => {
    vi.mocked(resendAllUndeliveredNotifications).mockResolvedValue({
      attempted: 2,
      delivered: 1,
      stillUndelivered: [SECOND],
    });
    renderPage();
    await screen.findByText('evt-1');

    await userEvent.click(screen.getByRole('button', { name: 'Resend all' }));
    const dialog = await screen.findByRole('dialog');
    expect(resendAllUndeliveredNotifications).not.toHaveBeenCalled();

    vi.mocked(fetchUndeliveredNotifications).mockResolvedValue(pageOf([SECOND]));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resend all' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith(
        '1 of 2 delivered',
        'The rest stay on the list.',
      ),
    );
    await waitFor(() => expect(screen.queryByText('evt-1')).not.toBeInTheDocument());
    expect(screen.getByText('evt-2')).toBeInTheDocument();
  });
});
