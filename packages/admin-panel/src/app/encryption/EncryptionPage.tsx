import type { ReactElement } from 'react';
import type { AdminPageProps } from '@/lib/admin-page';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Loader } from '@/components/ui/Loader/Loader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { StatusRegion } from '@/components/ui/StatusRegion/StatusRegion';
import {
  showErrorToast,
  showProgressToast,
  showSuccessToast,
} from '@/components/ui/Toast/toast-manager';
import { AddEncryptionKeyAction } from './components/AddEncryptionKeyAction/AddEncryptionKeyAction';
import { EncryptionKeyList } from './components/EncryptionKeyList/EncryptionKeyList';
import { EncryptionStatus } from './components/EncryptionStatus/EncryptionStatus';
import { ReencryptAction } from './components/ReencryptAction/ReencryptAction';
import { RotationScheduleAction } from './components/RotationScheduleAction/RotationScheduleAction';
import { SweepProgress } from './components/SweepProgress/SweepProgress';
import {
  ADD_KEY_SUCCESS_TITLE,
  REENCRYPT_ACCEPTED_TITLE,
  ROTATION_OFF_SUCCESS_TITLE,
  rotationSetTitle,
  UNABLE_TO_ADD_KEY_TITLE,
  UNABLE_TO_CHANGE_ROTATION_TITLE,
  UNABLE_TO_REENCRYPT_TITLE,
} from './constants/encryption-toasts';
import { useEncryption } from './hooks/useEncryption';
import { useSettledChangeToast } from './hooks/useSettledChangeToast';
import type {
  EncryptionKeyRotationInterval,
  EncryptionState,
} from '@/api/encryption/admin-encryption';
import { describeEncryptionStatus } from './utils/encryption-status';

function summarize(state: EncryptionState): string {
  const lead =
    describeEncryptionStatus(state) === 'on'
      ? 'Encryption is on.'
      : 'Encryption is on. Stored data is still being encrypted.';
  const count = state.keys.length;

  return `${lead} Showing ${count} encryption key${count === 1 ? '' : 's'}.`;
}

/**
 * Composes the Encryption section from `useEncryption`: the state card, key rotation and
 * re-encryption behind their confirms, the automatic-rotation schedule, the sweep's progress, and
 * the key history. Encryption is always on, so none of it is conditional on a switch. Every write
 * reports its outcome through a toast; a re-encrypt raises a second, settled toast once
 * `useSettledChangeToast` sees the background change finish. No design was supplied for this
 * screen; it uses the Tailwind primitives the other sections are built from.
 */
export function EncryptionPage({ eyebrow, title }: AdminPageProps): ReactElement {
  const { phase, state, error, refetch, pendingAction, setRotationInterval, addKey, reencrypt } =
    useEncryption();
  const { notifyPending } = useSettledChangeToast(state);

  async function handleRotationChange(
    interval: EncryptionKeyRotationInterval | null,
  ): Promise<void> {
    const outcome = await setRotationInterval(interval);

    if (!outcome.ok) {
      showErrorToast(UNABLE_TO_CHANGE_ROTATION_TITLE, outcome.error.message);
      return;
    }

    showSuccessToast(interval === null ? ROTATION_OFF_SUCCESS_TITLE : rotationSetTitle(interval));
  }

  async function handleAddKey(): Promise<void> {
    const outcome = await addKey();

    if (outcome.ok) {
      showSuccessToast(ADD_KEY_SUCCESS_TITLE);
    } else {
      showErrorToast(UNABLE_TO_ADD_KEY_TITLE, outcome.error.message);
    }
  }

  async function handleReencrypt(): Promise<void> {
    const outcome = await reencrypt();

    if (outcome.ok) {
      showProgressToast(REENCRYPT_ACCEPTED_TITLE);
      notifyPending(outcome.state);
    } else {
      showErrorToast(UNABLE_TO_REENCRYPT_TITLE, outcome.error.message);
    }
  }

  const ready = phase === 'ready' && state !== null;
  const writePending = pendingAction !== null;

  return (
    <>
      <PageHeader eyebrow={eyebrow} title={title}>
        {ready && <StatusRegion>{summarize(state)}</StatusRegion>}
      </PageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-8">
        {phase === 'loading' && <Loader label="Loading encryption settings…" />}
        {phase === 'error' && (
          <LoadFailure error={error} subject="encryption settings" onRetry={refetch} />
        )}
        {ready && (
          <>
            <EncryptionStatus state={state} />
            <PermissionGate requires="encryption:write" fallback="hidden">
              <div className="flex flex-wrap items-center gap-3">
                <AddEncryptionKeyAction
                  disabled={writePending}
                  pending={pendingAction === 'add-key'}
                  onAdd={() => {
                    void handleAddKey();
                  }}
                />
                <ReencryptAction
                  active={state.reencrypting}
                  disabled={writePending}
                  pending={pendingAction === 'reencrypt'}
                  onRequest={() => {
                    void handleReencrypt();
                  }}
                />
              </div>
            </PermissionGate>
            <PermissionGate requires="encryption:write" fallback="hidden">
              <RotationScheduleAction
                rotation={state.rotation}
                disabled={writePending}
                pending={pendingAction === 'rotation'}
                onChange={(interval) => {
                  void handleRotationChange(interval);
                }}
              />
            </PermissionGate>
            <SweepProgress progress={state.progress} />
            <EncryptionKeyList keys={state.keys} />
          </>
        )}
      </div>
    </>
  );
}
