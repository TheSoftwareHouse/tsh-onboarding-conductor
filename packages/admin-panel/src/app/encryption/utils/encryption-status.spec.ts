import { describe, expect, it } from 'vitest';
import type { EncryptionKey, EncryptionState } from '@/api/encryption/admin-encryption';
import { describeEncryptionStatus, isEncryptionChangeInFlight } from './encryption-status';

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

const pendingKey = createKey({ active: false, pendingActivation: true });

describe('describeEncryptionStatus', () => {
  it.each([
    ['on', createState()],
    ['encrypting', createState({ progress: { pending: 3, total: 12 } })],
    ['encrypting', createState({ reencrypting: true })],
    ['on', createState({ keys: [pendingKey, createKey({ active: false })] })],
  ] as const)('reads %s', (expected, state) => {
    expect(describeEncryptionStatus(state)).toBe(expected);
  });
});

describe('isEncryptionChangeInFlight', () => {
  it('is false in a settled state', () => {
    expect(isEncryptionChangeInFlight(createState())).toBe(false);
  });

  it('is true while the sweep still has rows to move', () => {
    expect(isEncryptionChangeInFlight(createState({ progress: { pending: 3, total: 12 } }))).toBe(
      true,
    );
  });

  it('is true while a re-encryption is requested', () => {
    expect(isEncryptionChangeInFlight(createState({ reencrypting: true }))).toBe(true);
  });

  it("is true while a rotation's incoming key is pending, even with no rows to move", () => {
    expect(
      isEncryptionChangeInFlight(
        createState({ keys: [pendingKey, createKey()], progress: { pending: 0, total: 0 } }),
      ),
    ).toBe(true);
  });
});
