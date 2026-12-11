import type { EncryptionKeyRotationInterval } from '@/api/encryption/admin-encryption';
import { ROTATION_INTERVAL_LABELS } from './rotation-intervals';

/** Progress-toast title once a re-encrypt request is accepted. */
export const REENCRYPT_ACCEPTED_TITLE =
  'Re-encrypting stored onboardings. This continues in the background; a second toast reports the result.';

/** Success-toast title once the re-encrypt settles. */
export const REENCRYPT_SETTLED_TITLE = 'Every stored onboarding is on the active key.';

/** Success-toast title for turning automatic key rotation off. */
export const ROTATION_OFF_SUCCESS_TITLE =
  'Automatic key rotation turned off. The key now changes only when you add one.';

/** Success-toast title for setting a rotation interval. */
export function rotationSetTitle(interval: EncryptionKeyRotationInterval): string {
  return `Automatic key rotation set to ${ROTATION_INTERVAL_LABELS[interval].toLowerCase()}.`;
}

/** Matches the design's existing add-key copy. */
export const ADD_KEY_SUCCESS_TITLE =
  'Added a new encryption key. New data uses it once it activates; stored onboardings move onto ' +
  'it as they are next written.';

export const UNABLE_TO_CHANGE_ROTATION_TITLE = 'Unable to change automatic key rotation:';
export const UNABLE_TO_ADD_KEY_TITLE = 'Unable to add a key:';
export const UNABLE_TO_REENCRYPT_TITLE = 'Unable to re-encrypt stored onboardings:';
