import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiKey } from '@/api/api-keys/api-keys';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { CreateApiKeyForm } from './CreateApiKeyForm';

vi.mock('@/api/api-keys/api-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/api-keys/api-keys')>()),
  createApiKey: vi.fn(),
  listApiKeys: vi.fn().mockResolvedValue([]),
}));

const { mockedErrorToast } = vi.hoisted(() => ({ mockedErrorToast: vi.fn() }));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: vi.fn(),
  showErrorToast: mockedErrorToast,
}));

const onCreated = vi.fn();

function renderForm() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <CreateApiKeyForm organizationId="org-1" onCreated={onCreated} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('CreateApiKeyForm', () => {
  it('creates the key with the trimmed label and hands it to the caller', async () => {
    const created = {
      id: 'k',
      name: 'CI',
      start: 'osk_',
      enabled: true,
      createdAt: new Date(),
      key: 'osk_full',
    };
    vi.mocked(createApiKey).mockResolvedValue(created);
    renderForm();

    await userEvent.type(screen.getByLabelText(/^Label/), '  CI  ');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));

    await waitFor(() => expect(createApiKey).toHaveBeenCalledWith('org-1', 'CI'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(screen.getByLabelText(/^Label/)).toHaveValue('');
  });

  it('rejects an empty or over-long label without calling the engine', async () => {
    renderForm();

    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('Enter a label.')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Label/), 'x'.repeat(65));
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('Use at most 64 characters.')).toBeInTheDocument();
    expect(createApiKey).not.toHaveBeenCalled();
  });

  it('reports a refused creation and keeps the input', async () => {
    vi.mocked(createApiKey).mockRejectedValue(new Error('Nope'));
    renderForm();

    await userEvent.type(screen.getByLabelText(/^Label/), 'CI');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('API key not created', 'Nope'),
    );
    expect(screen.getByLabelText(/^Label/)).toHaveValue('CI');
    expect(onCreated).not.toHaveBeenCalled();
  });
});
