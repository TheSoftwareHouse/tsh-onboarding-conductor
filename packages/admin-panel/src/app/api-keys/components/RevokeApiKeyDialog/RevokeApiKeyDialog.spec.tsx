import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revokeApiKey } from '@/api/api-keys/api-keys';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { RevokeApiKeyDialog } from './RevokeApiKeyDialog';

vi.mock('@/api/api-keys/api-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/api-keys/api-keys')>()),
  revokeApiKey: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const apiKey = { id: 'k-1', name: 'CI', start: 'osk_', enabled: true, createdAt: new Date() };
const onClose = vi.fn();

function renderDialog(key: typeof apiKey | null = apiKey) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RevokeApiKeyDialog apiKey={key} onClose={onClose} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('RevokeApiKeyDialog', () => {
  it('stays closed without a key', () => {
    renderDialog(null);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('revokes on confirmation, reports it and closes', async () => {
    vi.mocked(revokeApiKey).mockResolvedValue({} as never);
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(revokeApiKey).toHaveBeenCalledWith('k-1'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('CI revoked'));
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Cancel without revoking', async () => {
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(revokeApiKey).not.toHaveBeenCalled();
  });

  it('reports a failure and stays open', async () => {
    vi.mocked(revokeApiKey).mockRejectedValue(new Error('Boom'));
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('API key not revoked', 'Boom'),
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
