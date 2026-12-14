import { useCallback, useEffect, useRef } from 'react';
import type { EncryptionState } from '@/api/encryption/admin-encryption';
import { showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { REENCRYPT_SETTLED_TITLE } from '../constants/encryption-toasts';
import { isEncryptionChangeInFlight } from '../utils/encryption-status';

export interface UseSettledChangeToastResult {
  /** Marks the re-encrypt this page just started, so its settled toast fires once it finishes. */
  notifyPending: (result: EncryptionState) => void;
}

/**
 * Raises the Copy (Encryption) settled-success toast once a re-encrypt this page started
 * finishes in the background — the moment `isEncryptionChangeInFlight(state)` first turns `false`
 * after that write. Nothing fires for a change settling with no pending write from here.
 */
export function useSettledChangeToast(state: EncryptionState | null): UseSettledChangeToastResult {
  const pendingRef = useRef(false);

  useEffect(() => {
    if (pendingRef.current && state && !isEncryptionChangeInFlight(state)) {
      showSuccessToast(REENCRYPT_SETTLED_TITLE);
      pendingRef.current = false;
    }
  }, [state]);

  const notifyPending = useCallback((result: EncryptionState) => {
    // The write's own response may already show the change settled — nothing left to watch for.
    // A new write supersedes whatever this page was still waiting on.
    pendingRef.current = false;

    if (!isEncryptionChangeInFlight(result)) {
      showSuccessToast(REENCRYPT_SETTLED_TITLE);
      return;
    }

    pendingRef.current = true;
  }, []);

  return { notifyPending };
}
