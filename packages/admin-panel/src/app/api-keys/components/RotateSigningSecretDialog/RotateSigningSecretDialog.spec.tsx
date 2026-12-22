import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rotateSigningSecret } from '@/api/signing-secret/signing-secret';
import { formatDateTime } from '@/lib/format-date-time';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { RotateSigningSecretDialog } from './RotateSigningSecretDialog';

vi.mock('@/api/signing-secret/signing-secret', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/signing-secret/signing-secret')>()),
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

const onClose = vi.fn();
const onRotated = vi.fn();

function renderDialog(open = true, previousExpiresAt: string | null = null) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RotateSigningSecretDialog
        open={open}
        previousExpiresAt={previousExpiresAt}
        onRotated={onRotated}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('RotateSigningSecretDialog', () => {
  it('stays closed until opened', () => {
    renderDialog(false);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('promises the previous secret a grace period when no rotation window is open', () => {
    renderDialog();

    expect(
      screen.getByText(/The previous secret keeps verifying for a limited time/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/stops working immediately/)).not.toBeInTheDocument();
  });

  it('warns that rotating during an open window drops the previous secret at once', () => {
    const previousExpiresAt = '2026-12-04T10:00:00.000Z';
    renderDialog(true, previousExpiresAt);

    expect(
      screen.getByText(
        `A previous secret is still valid until ${formatDateTime(previousExpiresAt)}. If you rotate now, it stops working immediately. Before you continue, make sure your receiver uses the current secret.`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/keeps verifying for a limited time/)).not.toBeInTheDocument();
  });

  it('rotates on confirmation, reports it and closes', async () => {
    vi.mocked(rotateSigningSecret).mockResolvedValue({
      createdAt: '2026-12-01T10:00:00.000Z',
      rotatedAt: '2026-12-03T10:00:00.000Z',
      previousExpiresAt: '2026-12-04T10:00:00.000Z',
    });
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Rotate' }));

    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('Signing secret rotated'));
    expect(onRotated).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Cancel without rotating', async () => {
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(rotateSigningSecret).not.toHaveBeenCalled();
  });

  it('reports a failure and stays open', async () => {
    vi.mocked(rotateSigningSecret).mockRejectedValue(new Error('boom'));
    renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Rotate' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Signing secret not rotated', 'boom'),
    );
    expect(onRotated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
