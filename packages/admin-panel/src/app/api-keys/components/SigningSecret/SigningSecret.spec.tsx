import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSigningSecret,
  revealSigningSecret,
  rotateSigningSecret,
} from '@/api/signing-secret/signing-secret';
import type { EnginePermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { SigningSecret } from './SigningSecret';

vi.mock('@/api/signing-secret/signing-secret', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/signing-secret/signing-secret')>()),
  fetchSigningSecret: vi.fn(),
  revealSigningSecret: vi.fn(),
  rotateSigningSecret: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const SECRET = 'whsec_SECRETVALUEnobodyShouldKeep';
const METADATA = {
  createdAt: '2026-12-01T10:00:00.000Z',
  rotatedAt: null,
  previousExpiresAt: null,
};

function accessWith(...held: EnginePermission[]): Access {
  return {
    can: (permission) => held.includes(permission),
    canInOrganization: () => false,
    isSuperadmin: false,
    organizationRole: 'admin',
    platformRole: null,
  };
}

function renderSection(access: Access = accessWith('signingSecret:read', 'signingSecret:write')) {
  const client = createQueryClient();
  render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={client}>
        <SigningSecret />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchSigningSecret).mockResolvedValue(METADATA);
});

afterEach(() => {
  cleanup();
});

describe('SigningSecret', () => {
  it('shows the value masked until it is revealed', async () => {
    renderSection();

    const field = await screen.findByLabelText('Signing secret');
    expect(field).toHaveValue('whsec_••••••••••••••••');
    expect(revealSigningSecret).not.toHaveBeenCalled();
  });

  it('reveals the value the API returns, keeps it out of the caches, and hides it again', async () => {
    vi.mocked(revealSigningSecret).mockResolvedValue({ secret: SECRET, previousExpiresAt: null });
    const client = renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Reveal' }));

    expect(await screen.findByDisplayValue(SECRET)).toBeInTheDocument();
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(SECRET);
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));

    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));

    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
  });

  it('reports a failed reveal and stays masked', async () => {
    vi.mocked(revealSigningSecret).mockRejectedValue(new Error('boom'));
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Reveal' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Signing secret not revealed', 'boom'),
    );
    expect(screen.getByLabelText('Signing secret')).toHaveValue('whsec_••••••••••••••••');
  });

  it('asks for confirmation before rotating, then refreshes the metadata and hides a revealed value', async () => {
    vi.mocked(revealSigningSecret).mockResolvedValue({ secret: SECRET, previousExpiresAt: null });
    vi.mocked(rotateSigningSecret).mockResolvedValue({
      createdAt: METADATA.createdAt,
      rotatedAt: '2026-12-03T10:00:00.000Z',
      previousExpiresAt: '2026-12-04T10:00:00.000Z',
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Reveal' }));
    await screen.findByDisplayValue(SECRET);

    await userEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rotate the signing secret' });
    expect(rotateSigningSecret).not.toHaveBeenCalled();

    vi.mocked(fetchSigningSecret).mockResolvedValue({
      createdAt: METADATA.createdAt,
      rotatedAt: '2026-12-03T10:00:00.000Z',
      previousExpiresAt: '2026-12-04T10:00:00.000Z',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));

    await waitFor(() => expect(rotateSigningSecret).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetchSigningSecret).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Previous secret still valid until/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('hides Rotate without signingSecret:write', async () => {
    renderSection(accessWith('signingSecret:read'));

    expect(await screen.findByRole('button', { name: 'Reveal' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rotate' })).not.toBeInTheDocument();
  });

  it('shows the window end only while previousExpiresAt is set', async () => {
    vi.mocked(fetchSigningSecret).mockResolvedValue({
      ...METADATA,
      previousExpiresAt: '2026-12-04T10:00:00.000Z',
    });
    renderSection();

    expect(
      await screen.findByText(/Previous secret still valid until 4 Dec 2026/),
    ).toBeInTheDocument();
  });

  it('shows no window line when previousExpiresAt is null', async () => {
    renderSection();

    await screen.findByLabelText('Signing secret');
    expect(screen.queryByText(/Previous secret still valid/)).not.toBeInTheDocument();
  });
});
