import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CreatedApiKey } from './CreatedApiKey';

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));
vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const apiKey = {
  id: 'k',
  name: 'CI',
  start: 'osk_',
  enabled: true,
  createdAt: new Date(),
  key: 'osk_full',
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CreatedApiKey', () => {
  it('shows the value read-only with the one-time notice', () => {
    render(<CreatedApiKey apiKey={apiKey} onDismiss={vi.fn()} />);

    expect(screen.getByDisplayValue('osk_full')).toHaveAttribute('readonly');
    expect(screen.getByText('Copy this key now. It will not be shown again.')).toBeInTheDocument();
  });

  it('copies the value and reports it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CreatedApiKey apiKey={apiKey} onDismiss={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('osk_full'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('Key copied.'));
  });

  it('reports an unavailable clipboard', async () => {
    vi.stubGlobal('navigator', {});
    render(<CreatedApiKey apiKey={apiKey} onDismiss={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(mockedErrorToast).toHaveBeenCalledWith(
      'Unable to copy the key:',
      'The clipboard is unavailable.',
    );
  });

  it('hands dismissal to the caller', async () => {
    const onDismiss = vi.fn();
    render(<CreatedApiKey apiKey={apiKey} onDismiss={onDismiss} />);

    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(onDismiss).toHaveBeenCalled();
  });
});
