import type { ChipTone } from '@/components/ui/Chip/Chip';
import type { EncryptionState } from '@/api/encryption/admin-encryption';

/**
 * What the ring is doing right now. Encryption is always on, so the only question is whether the
 * background sweep is still moving rows onto the active key.
 */
export type EncryptionDisplayStatus = 'on' | 'encrypting';

export const ENCRYPTION_STATUS_LABELS: Record<EncryptionDisplayStatus, string> = {
  on: 'On',
  encrypting: 'Encrypting',
};

/** `strong` for the settled state, amber while the sweep is still working. */
export const ENCRYPTION_STATUS_TONES: Record<EncryptionDisplayStatus, ChipTone> = {
  on: 'strong',
  encrypting: 'attention',
};

export function describeEncryptionStatus(state: EncryptionState): EncryptionDisplayStatus {
  return state.progress.pending > 0 || state.reencrypting ? 'encrypting' : 'on';
}

/**
 * Whether the engine is still working: rows the background sweep has yet to move, a
 * re-encryption requested and not finished, or a key waiting out its activation grace window.
 * `false` only in a settled state, which is when the page has nothing to watch.
 */
export function isEncryptionChangeInFlight(state: EncryptionState): boolean {
  return (
    state.reencrypting ||
    state.progress.pending > 0 ||
    state.keys.some((key) => key.pendingActivation)
  );
}
