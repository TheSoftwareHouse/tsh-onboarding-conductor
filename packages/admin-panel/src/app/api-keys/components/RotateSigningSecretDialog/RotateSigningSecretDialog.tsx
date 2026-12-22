import type { ReactElement } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { useMutation } from '@tanstack/react-query';
import { signingSecretMutations } from '@/api/signing-secret/signing-secret-mutations';
import { Button } from '@/components/ui/Button/Button';
import { Close } from '@/components/ui/icons';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';
import { formatDateTime } from '@/lib/format-date-time';

export interface RotateSigningSecretDialogProps {
  open: boolean;
  /**
   * End of an open rotation window, or null. Rotating again drops that previous secret at once, so
   * the dialog warns instead of promising a grace period.
   */
  previousExpiresAt: string | null;
  /** Called after a successful rotation, before the dialog closes. */
  onRotated: () => void;
  onClose: () => void;
}

/** Confirms replacing the signing secret; a failure surfaces as a toast, not here. */
export function RotateSigningSecretDialog({
  open,
  previousExpiresAt,
  onRotated,
  onClose,
}: RotateSigningSecretDialogProps): ReactElement {
  const rotate = useMutation(signingSecretMutations.rotate());

  const handleConfirm = (): void => {
    rotate.mutate(undefined, {
      onSuccess: () => {
        showSuccessToast('Signing secret rotated');
        onRotated();
        onClose();
      },
      onError: (error) => showErrorToast('Signing secret not rotated', error.message),
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !rotate.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-tsh-black/35" />
        <Dialog.Viewport className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto px-6 py-16">
          <Dialog.Popup className="w-full max-w-160 border border-border-strong bg-bg-page">
            <header className="flex items-start justify-between gap-6 border-b border-border-hair p-6">
              <div className="flex flex-col gap-1.5">
                <Typography variant="caps-tiny" className="text-fg-4">
                  API keys
                </Typography>
                <Dialog.Title render={<Typography variant="h6" as="h2" />}>
                  Rotate the signing secret
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label="Close"
                disabled={rotate.isPending}
                className="cursor-pointer text-fg-3 hover:text-fg-1"
              >
                <Close aria-hidden className="size-6" />
              </Dialog.Close>
            </header>
            <div className="p-6">
              {previousExpiresAt === null ? (
                <Typography variant="body-md">
                  Notifications are signed with a new secret from now on. The previous secret keeps
                  verifying for a limited time, so update your receiver before it expires.
                </Typography>
              ) : (
                <Typography variant="body-md">
                  A previous secret is still valid until {formatDateTime(previousExpiresAt)}. If you
                  rotate now, it stops working immediately. Before you continue, make sure your
                  receiver uses the current secret.
                </Typography>
              )}
            </div>
            <footer className="flex items-center gap-3 border-t border-border-hair px-6 py-5">
              <Button variant="primary" disabled={rotate.isPending} onClick={handleConfirm}>
                {rotate.isPending ? 'Rotating…' : 'Rotate'}
              </Button>
              <Button variant="outline" disabled={rotate.isPending} onClick={onClose}>
                Cancel
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
