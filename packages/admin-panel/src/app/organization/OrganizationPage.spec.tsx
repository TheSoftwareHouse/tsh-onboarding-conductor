import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchActiveOrganization } from '@/api/organization/organization';
import {
  fetchOrganizationSettings,
  updateOrganizationSettings,
} from '@/api/organization-settings/organization-settings';
import type { EnginePermission, OrganizationPermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { OrganizationPage } from './OrganizationPage';

vi.mock('@/api/organization/organization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/organization/organization')>()),
  fetchActiveOrganization: vi.fn(),
}));

vi.mock('@/api/organization-settings/organization-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/organization-settings/organization-settings')>()),
  fetchOrganizationSettings: vi.fn(),
  updateOrganizationSettings: vi.fn(),
}));

vi.mock('./components/MembersTable/MembersTable', () => ({
  MembersTable: ({ members }: { members: unknown[] }) => <p>members: {members.length}</p>,
}));
vi.mock('./components/InvitationsTable/InvitationsTable', () => ({
  InvitationsTable: ({ invitations }: { invitations: unknown[] }) => (
    <p>invitations: {invitations.length}</p>
  ),
}));
vi.mock('./components/InviteForm/InviteForm', () => ({
  InviteForm: () => <p>invite form</p>,
}));

function renderPage(access: Access = accessWith('invitation:create')) {
  return render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={createQueryClient()}>
        <OrganizationPage eyebrow="Admin" title="Organization" />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
}

function accessWith(...held: OrganizationPermission[]): Access {
  return accessWithEngine([], ...held);
}

function accessWithEngine(engine: EnginePermission[], ...held: OrganizationPermission[]): Access {
  return {
    can: (permission) => engine.includes(permission),
    canInOrganization: (permission) => held.includes(permission),
    isSuperadmin: false,
    organizationRole: 'manager',
    platformRole: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('OrganizationPage', () => {
  it('shows the organization with its members and only its pending invitations', async () => {
    vi.mocked(fetchActiveOrganization).mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      members: [{ id: 'm-1' }, { id: 'm-2' }],
      invitations: [
        { id: 'i-1', status: 'pending' },
        { id: 'i-2', status: 'accepted' },
        { id: 'i-3', status: 'canceled' },
      ],
    } as never);

    renderPage();

    expect(await screen.findAllByText('Acme')).not.toHaveLength(0);
    expect(screen.getByText('members: 2')).toBeInTheDocument();
    expect(screen.getByText('invitations: 1')).toBeInTheDocument();
    expect(screen.getByText('invite form')).toBeInTheDocument();
  });

  it('shows the General section first, editable only with organization:update', async () => {
    vi.mocked(fetchActiveOrganization).mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      members: [],
      invitations: [],
    } as never);

    renderPage(accessWith('organization:update'));

    expect(await screen.findByRole('heading', { name: 'General' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Acme');

    cleanup();
    renderPage(accessWith());

    expect(await screen.findByRole('heading', { name: 'General' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
  });

  it('says so when the session has no active organization', async () => {
    vi.mocked(fetchActiveOrganization).mockResolvedValue(null as never);

    renderPage();

    expect(await screen.findByText('No active organization')).toBeInTheDocument();
    expect(screen.queryByText('invite form')).not.toBeInTheDocument();
  });

  it('reports a failed load', async () => {
    vi.mocked(fetchActiveOrganization).mockRejectedValue(new Error('Boom'));

    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load the organization');
    expect(alert).toHaveTextContent('Boom');
    expect(screen.queryByText('invite form')).not.toBeInTheDocument();
  });

  it('shows empty members and invitations under their tables', async () => {
    vi.mocked(fetchActiveOrganization).mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      members: [],
      invitations: [{ id: 'i-2', status: 'accepted' }],
    } as never);

    renderPage();

    expect(await screen.findByText('No members')).toBeInTheDocument();
    expect(screen.getByText('members: 0')).toBeInTheDocument();
    expect(screen.getByText('No pending invitations')).toBeInTheDocument();
    expect(screen.getByText('invitations: 0')).toBeInTheDocument();
  });

  it('hides the invite form and its hint from an operator without invitation:create', async () => {
    vi.mocked(fetchActiveOrganization).mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      members: [{ id: 'm-1' }],
      invitations: [],
    } as never);

    renderPage(accessWith());

    expect(await screen.findByText('members: 1')).toBeInTheDocument();
    expect(screen.queryByText('invite form')).not.toBeInTheDocument();
    expect(screen.queryByText('Invite')).not.toBeInTheDocument();
    expect(screen.getByText('No pending invitations')).toBeInTheDocument();
    expect(screen.queryByText(/Invite someone above/)).not.toBeInTheDocument();
  });

  describe('Customer data', () => {
    const ORGANIZATION = { id: 'org-1', name: 'Acme', members: [], invitations: [] } as never;

    it('lets an operator with settings:write change the value, and saves it', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);
      vi.mocked(fetchOrganizationSettings).mockResolvedValue({
        localRecord: 'full',
        generalNotificationUrl: null,
      });
      vi.mocked(updateOrganizationSettings).mockResolvedValue({
        localRecord: 'essentials',
        generalNotificationUrl: null,
      });
      const user = userEvent.setup();

      renderPage(accessWithEngine(['settings:read', 'settings:write']));

      expect(await screen.findByRole('heading', { name: 'Customer data' })).toBeInTheDocument();
      const select = await screen.findByLabelText('When customer data is sent on');
      expect(select).toHaveValue('full');

      await user.selectOptions(select, 'essentials');

      expect(updateOrganizationSettings).toHaveBeenCalledWith({ localRecord: 'essentials' });
      expect(await screen.findByDisplayValue('Keep essentials only')).toBeInTheDocument();
    });

    it('shows a manager the value as text, with no control', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);
      vi.mocked(fetchOrganizationSettings).mockResolvedValue({
        localRecord: 'essentials',
        generalNotificationUrl: null,
      });

      renderPage(accessWithEngine(['settings:read']));

      expect(await screen.findByText('Keep essentials only')).toBeInTheDocument();
      expect(screen.queryByLabelText('When customer data is sent on')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    });

    it('omits the section and never reads the settings without settings:read', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);

      renderPage(accessWithEngine([]));

      expect(await screen.findByText('Members')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Customer data' })).not.toBeInTheDocument();
      expect(fetchOrganizationSettings).not.toHaveBeenCalled();
    });

    it('omits the Notifications section without settings:read', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);

      renderPage(accessWithEngine([]));

      expect(await screen.findByText('Members')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Notifications' })).not.toBeInTheDocument();
    });

    it('shows the Notifications section to an operator with settings:read', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);
      vi.mocked(fetchOrganizationSettings).mockResolvedValue({
        localRecord: 'full',
        generalNotificationUrl: null,
      });

      renderPage(accessWithEngine(['settings:read']));

      expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeInTheDocument();
    });

    it('shows a loader while the setting loads', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);
      vi.mocked(fetchOrganizationSettings).mockReturnValue(new Promise(() => undefined));

      renderPage(accessWithEngine(['settings:read']));

      expect(await screen.findByText('Loading the customer data setting…')).toBeInTheDocument();
    });

    it('reports a failed load of the setting without taking the page down', async () => {
      vi.mocked(fetchActiveOrganization).mockResolvedValue(ORGANIZATION);
      vi.mocked(fetchOrganizationSettings).mockRejectedValue(new Error('Boom'));

      renderPage(accessWithEngine(['settings:read']));

      expect(
        await screen.findByText('Unable to load the customer data setting'),
      ).toBeInTheDocument();
      expect(screen.getByText('Members')).toBeInTheDocument();
    });
  });
});
