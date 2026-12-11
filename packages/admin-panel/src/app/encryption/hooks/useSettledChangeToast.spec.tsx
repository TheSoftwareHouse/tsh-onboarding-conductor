import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncryptionKey, EncryptionState } from '@/api/encryption/admin-encryption';
import { showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { REENCRYPT_SETTLED_TITLE } from '../constants/encryption-toasts';
import { useSettledChangeToast } from './useSettledChangeToast';

vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: vi.fn(),
}));

const mockedShowSuccessToast = vi.mocked(showSuccessToast);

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

const SETTLED = createState({ reencrypting: false });
const IN_FLIGHT = createState({ reencrypting: true });

beforeEach(() => {
  mockedShowSuccessToast.mockReset();
});

describe('useSettledChangeToast', () => {
  it('raises nothing when no change is pending', () => {
    const { rerender } = renderHook(({ state }) => useSettledChangeToast(state), {
      initialProps: { state: IN_FLIGHT as EncryptionState | null },
    });

    rerender({ state: SETTLED });

    expect(mockedShowSuccessToast).not.toHaveBeenCalled();
  });

  it('settles a pending re-encrypt once the state stops being in flight', () => {
    const { result, rerender } = renderHook(({ state }) => useSettledChangeToast(state), {
      initialProps: { state: IN_FLIGHT as EncryptionState | null },
    });

    act(() => {
      result.current.notifyPending(IN_FLIGHT);
    });
    expect(mockedShowSuccessToast).not.toHaveBeenCalled();

    rerender({ state: SETTLED });

    expect(mockedShowSuccessToast).toHaveBeenCalledExactlyOnceWith(REENCRYPT_SETTLED_TITLE);
  });

  it("raises the settled toast immediately when the write's own response already reports settled", () => {
    const { result } = renderHook(({ state }) => useSettledChangeToast(state), {
      initialProps: { state: SETTLED as EncryptionState | null },
    });

    act(() => {
      result.current.notifyPending(SETTLED);
    });

    expect(mockedShowSuccessToast).toHaveBeenCalledExactlyOnceWith(REENCRYPT_SETTLED_TITLE);
  });
});
