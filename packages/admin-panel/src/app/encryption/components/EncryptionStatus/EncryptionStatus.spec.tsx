import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EncryptionStatus } from './EncryptionStatus';
import type { EncryptionKey, EncryptionState } from '@/api/encryption/admin-encryption';

afterEach(() => {
  cleanup();
});

function createKey(overrides: Partial<EncryptionKey> = {}): EncryptionKey {
  return {
    id: '01a0ae98-ad4d-72ac-9f17-74e08efa00fd',
    createdAt: '2026-09-17T09:00:36.572Z',
    createdBy: 'operator-oid',
    activatedAt: '2026-09-17T09:00:51.557Z',
    deletedAt: null,
    active: true,
    pendingActivation: false,
    ...overrides,
  };
}

function createState(overrides: Partial<EncryptionState> = {}): EncryptionState {
  return {
    keys: [createKey()],
    rotation: { interval: '1w', nextRotationAt: '2026-09-24T09:00:36.572Z' },
    progress: { pending: 0, total: 12 },
    reencrypting: false,
    ...overrides,
  };
}

function renderStatus(state: EncryptionState): HTMLElement {
  render(<EncryptionStatus state={state} />);
  return screen.getByRole('region', { name: 'Encryption status' });
}

describe('EncryptionStatus', () => {
  it('reads On with a settled explanation when nothing is left to move', () => {
    const region = renderStatus(createState());

    expect(within(region).getByText('On')).toBeInTheDocument();
    expect(
      within(region).getByText('New onboarding data is encrypted before it reaches the database.'),
    ).toBeInTheDocument();
  });

  it('reads Encrypting while the sweep still has rows to move', () => {
    const region = renderStatus(createState({ progress: { pending: 3, total: 12 } }));

    expect(within(region).getByText('Encrypting')).toBeInTheDocument();
    expect(
      within(region).getByText(
        'Stored data is still being moved onto the active key in the background.',
      ),
    ).toBeInTheDocument();
  });

  it('reads Encrypting while a re-encryption is outstanding', () => {
    const region = renderStatus(createState({ reencrypting: true }));

    expect(within(region).getByText('Encrypting')).toBeInTheDocument();
  });
});
