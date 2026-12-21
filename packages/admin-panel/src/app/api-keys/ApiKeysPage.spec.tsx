import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiKey, listApiKeys, revokeApiKey } from '@/api/api-keys/api-keys';
import {
  fetchAdminSession,
  type EnginePermission,
  type OrganizationPermission,
} from '@/api/session/session';
import { fetchSigningSecret } from '@/api/signing-secret/signing-secret';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ApiKeysPage } from './ApiKeysPage';

vi.mock('@/api/api-keys/api-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/api-keys/api-keys')>()),
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));
vi.mock('@/api/signing-secret/signing-secret', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/signing-secret/signing-secret')>()),
  fetchSigningSecret: vi.fn(),
}));
vi.mock('@/api/session/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/session/session')>()),
  fetchAdminSession: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const SECRET = 'osk_SECRETVALUEnobodyShouldKeep';
const EXISTING = {
  id: 'k-1',
  name: 'CI',
  start: 'osk_AbC',
  enabled: true,
  createdAt: new Date('2026-01-02'),
};

function accessWith(held: OrganizationPermission[], engineHeld: EnginePermission[] = []): Access {
  return {
    can: (permission) => engineHeld.includes(permission),
    canInOrganization: (permission) => held.includes(permission),
    isSuperadmin: false,
    organizationRole: 'admin',
    platformRole: null,
  };
}

function renderPage(
  access: Access = accessWith(['apiKey:read', 'apiKey:create', 'apiKey:delete']),
) {
  const client = createQueryClient();
  render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={client}>
        <ApiKeysPage eyebrow="Admin" title="API keys" />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAdminSession).mockResolvedValue({ organizationId: 'org-1' } as never);
  vi.mocked(listApiKeys).mockResolvedValue([EXISTING]);
  vi.mocked(fetchSigningSecret).mockResolvedValue({
    createdAt: '2026-12-01T10:00:00.000Z',
    rotatedAt: null,
    previousExpiresAt: null,
  });
});

afterEach(() => {
  cleanup();
});

describe('ApiKeysPage', () => {
  it('lists the keys with label, start and date, never a full value', async () => {
    renderPage();

    expect(await screen.findByText('CI')).toBeInTheDocument();
    expect(screen.getByText('osk_AbC…')).toBeInTheDocument();
    expect(listApiKeys).toHaveBeenCalledWith('org-1');
  });

  it('shows a created key once, then drops it on dismissal and after a refetch', async () => {
    vi.mocked(createApiKey).mockResolvedValue({
      id: 'k-2',
      name: 'Backend',
      start: 'osk_Xyz',
      enabled: true,
      createdAt: new Date(),
      key: SECRET,
    });
    const client = renderPage();

    await userEvent.type(await screen.findByLabelText(/^Label/), 'Backend');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));

    expect(await screen.findByDisplayValue(SECRET)).toBeInTheDocument();
    expect(createApiKey).toHaveBeenCalledWith('org-1', 'Backend');
    // The secret reaches neither the query cache nor the mutation cache.
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(SECRET);
    // `reset()` plus `gcTime: 0` leaves no finished mutation holding the secret.
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));

    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
    await client.refetchQueries();
    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });

  it('revokes a key after confirmation, reports it and closes the dialog', async () => {
    vi.mocked(revokeApiKey).mockResolvedValue({} as never);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Revoke CI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke CI' });
    expect(revokeApiKey).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(revokeApiKey).toHaveBeenCalledWith('k-1'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('CI revoked'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('hides the create form and the revoke action without the permissions', async () => {
    renderPage(accessWith(['apiKey:read']));

    expect(await screen.findByText('CI')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke CI' })).not.toBeInTheDocument();
  });

  it('denies the page, and fires no query, without apiKey:read', () => {
    renderPage(accessWith([]));

    expect(screen.getByText('No access to API keys')).toBeInTheDocument();
    expect(fetchAdminSession).not.toHaveBeenCalled();
  });

  it('says so when the session has no active organization', async () => {
    vi.mocked(fetchAdminSession).mockResolvedValue({ organizationId: null } as never);
    renderPage();

    expect(await screen.findByText('No active organization')).toBeInTheDocument();
    expect(listApiKeys).not.toHaveBeenCalled();
  });

  it('shows the empty state when there are no keys', async () => {
    vi.mocked(listApiKeys).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('No API keys')).toBeInTheDocument();
  });

  it('shows the signing secret section only with signingSecret:read', async () => {
    renderPage(accessWith(['apiKey:read'], ['signingSecret:read']));

    expect(await screen.findByRole('heading', { name: 'Signing secret' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Reveal' })).toBeInTheDocument();
  });

  it('hides the signing secret section, and fires no query, without signingSecret:read', async () => {
    renderPage(accessWith(['apiKey:read']));

    expect(await screen.findByText('CI')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Signing secret' })).not.toBeInTheDocument();
    expect(fetchSigningSecret).not.toHaveBeenCalled();
  });
});
