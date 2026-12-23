import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchOrganizationSettings,
  updateOrganizationSettings,
} from '@/api/organization-settings/organization-settings';
import type { EnginePermission } from '@/api/session/session';
import { ApiError } from '@/services/api/api-error';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { NotificationsSection } from './NotificationsSection';

vi.mock('@/api/organization-settings/organization-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/organization-settings/organization-settings')>()),
  fetchOrganizationSettings: vi.fn(),
  updateOrganizationSettings: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const ADDRESS = 'https://hooks.example.com/general';
const LABEL = 'General notification address';

function accessWith(held: EnginePermission[]): Access {
  return {
    can: (permission) => held.includes(permission),
    canInOrganization: () => false,
    isSuperadmin: false,
    organizationRole: 'admin',
    platformRole: null,
  };
}

function renderSection(held: EnginePermission[]) {
  render(
    <AccessContext.Provider value={accessWith(held)}>
      <QueryClientProvider client={createQueryClient()}>
        <NotificationsSection />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchOrganizationSettings).mockResolvedValue({
    localRecord: 'full',
    generalNotificationUrl: ADDRESS,
  });
});

afterEach(() => {
  cleanup();
});

describe('NotificationsSection', () => {
  it('lets an admin change the address and saves it', async () => {
    vi.mocked(updateOrganizationSettings).mockResolvedValue({
      localRecord: 'full',
      generalNotificationUrl: 'https://hooks.example.com/new',
    });
    const user = userEvent.setup();
    renderSection(['settings:read', 'settings:write']);

    const input = await screen.findByLabelText(LABEL);
    expect(input).toHaveValue(ADDRESS);
    await user.clear(input);
    await user.type(input, '  https://hooks.example.com/new  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(updateOrganizationSettings).toHaveBeenCalledWith({
        generalNotificationUrl: 'https://hooks.example.com/new',
      }),
    );
    await waitFor(() =>
      expect(mockedSuccessToast).toHaveBeenCalledWith('Notification address saved'),
    );
    expect(screen.getByLabelText(LABEL)).toHaveValue('https://hooks.example.com/new');
  });

  it('saves null when the field is emptied', async () => {
    vi.mocked(updateOrganizationSettings).mockResolvedValue({
      localRecord: 'full',
      generalNotificationUrl: null,
    });
    const user = userEvent.setup();
    renderSection(['settings:read', 'settings:write']);

    await user.clear(await screen.findByLabelText(LABEL));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(updateOrganizationSettings).toHaveBeenCalledWith({ generalNotificationUrl: null }),
    );
    expect(screen.getByLabelText(LABEL)).toHaveValue('');
  });

  it('reports a refused address as an error toast and keeps the edit', async () => {
    vi.mocked(updateOrganizationSettings).mockRejectedValue(
      new ApiError('The notification address is not a valid URL.', { status: 400 }),
    );
    const user = userEvent.setup();
    renderSection(['settings:read', 'settings:write']);

    const input = await screen.findByLabelText(LABEL);
    await user.clear(input);
    await user.type(input, 'nope');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith(
        'Notification address not saved',
        'The notification address is not a valid URL.',
      ),
    );
    expect(screen.getByLabelText(LABEL)).toHaveValue('nope');
  });

  it('discards an edit', async () => {
    const user = userEvent.setup();
    renderSection(['settings:read', 'settings:write']);

    const input = await screen.findByLabelText(LABEL);
    await user.type(input, 'x');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(input).toHaveValue(ADDRESS);
  });

  it('shows a manager the address as text, with no field and no Save', async () => {
    renderSection(['settings:read']);

    expect(await screen.findByText(ADDRESS)).toBeInTheDocument();
    expect(screen.queryByLabelText(LABEL)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});
