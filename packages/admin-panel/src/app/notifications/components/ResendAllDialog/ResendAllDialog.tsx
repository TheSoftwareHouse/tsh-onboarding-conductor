import type { ReactElement } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { useMutation } from '@tanstack/react-query';
import { RESEND_ALL_LIMIT } from '@/api/notifications/notifications';
import { notificationsMutations } from '@/api/notifications/notifications-mutations';
import { Button } from '@/components/ui/Button/Button';
import { Close } from '@/components/ui/icons';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';

export interface ResendAllDialogProps {
  open: boolean;
  /** How many notifications are undelivered now, as the list reports it. */
  count: number;
  onClose: () => void;
}

/**
 * Confirms one signed attempt at each undelivered notification, at most the `RESEND_ALL_LIMIT` most
 * recent; the outcome surfaces as a toast.
 */
export function ResendAllDialog({ open, count, onClose }: ResendAllDialogProps): ReactElement {
  const resendAll = useMutation(notificationsMutations.resendAll());

  const handleConfirm = (): void => {
    resendAll.mutate(undefined, {
      onSuccess: (result) => {
        const summary = `${result.delivered} of ${result.attempted} delivered`;
        if (result.delivered === result.attempted) {
          showSuccessToast(summary);
        } else {
          showErrorToast(summary, 'The rest stay on the list.');
        }
        onClose();
      },
      onError: (error) => showErrorToast('Notifications not resent', error.message),
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !resendAll.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-tsh-black/35" />
        <Dialog.Viewport className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto px-6 py-16">
          <Dialog.Popup className="w-full max-w-160 border border-border-strong bg-bg-page">
            <header className="flex items-start justify-between gap-6 border-b border-border-hair p-6">
              <div className="flex flex-col gap-1.5">
                <Typography variant="caps-tiny" className="text-fg-4">
                  Undelivered notifications
                </Typography>
                <Dialog.Title render={<Typography variant="h6" as="h2" />}>
                  Resend all notifications
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label="Close"
                disabled={resendAll.isPending}
                className="cursor-pointer text-fg-3 hover:text-fg-1"
              >
                <Close aria-hidden className="size-6" />
              </Dialog.Close>
            </header>
            <div className="p-6">
              <Typography variant="body-md">
                {count > RESEND_ALL_LIMIT
                  ? `Makes one signed attempt now at each of the ${RESEND_ALL_LIMIT} most recent of the ${count} undelivered notifications.`
                  : `Makes one signed attempt now at each of the ${count} undelivered ${count === 1 ? 'notification' : 'notifications'}.`}
              </Typography>
            </div>
            <footer className="flex items-center gap-3 border-t border-border-hair px-6 py-5">
              <Button variant="outline" disabled={resendAll.isPending} onClick={handleConfirm}>
                {resendAll.isPending ? 'Resending…' : 'Resend all'}
              </Button>
              <Button variant="secondary" disabled={resendAll.isPending} onClick={onClose}>
                Cancel
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
