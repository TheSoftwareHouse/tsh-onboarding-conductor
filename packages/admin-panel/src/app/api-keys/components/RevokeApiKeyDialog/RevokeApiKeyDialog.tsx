import type { ReactElement } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { useMutation } from '@tanstack/react-query';
import { apiKeysMutations } from '@/api/api-keys/api-keys-mutations';
import type { ApiKeySummary } from '@/api/api-keys/api-keys';
import { Button } from '@/components/ui/Button/Button';
import { Close } from '@/components/ui/icons';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';

export interface RevokeApiKeyDialogProps {
  /** The key to revoke; null keeps the dialog closed. */
  apiKey: ApiKeySummary | null;
  onClose: () => void;
}

/** Confirms the irreversible revocation of a key; a failure surfaces as a toast, not here. */
export function RevokeApiKeyDialog({ apiKey, onClose }: RevokeApiKeyDialogProps): ReactElement {
  const revoke = useMutation(apiKeysMutations.revoke());
  const label = apiKey?.name ?? 'this key';

  const handleConfirm = (): void => {
    if (!apiKey) return;
    revoke.mutate(apiKey.id, {
      onSuccess: () => {
        showSuccessToast(`${label} revoked`);
        onClose();
      },
      onError: (error) => showErrorToast('API key not revoked', error.message),
    });
  };

  return (
    <Dialog.Root
      open={apiKey !== null}
      onOpenChange={(open) => !open && !revoke.isPending && onClose()}
    >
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
                  Revoke {label}
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label="Close"
                disabled={revoke.isPending}
                className="cursor-pointer text-fg-3 hover:text-fg-1"
              >
                <Close aria-hidden className="size-6" />
              </Dialog.Close>
            </header>
            <div className="p-6">
              <Typography variant="body-md">
                Revoking is permanent: anything using {label} stops working immediately.
              </Typography>
            </div>
            <footer className="flex items-center gap-3 border-t border-border-hair px-6 py-5">
              <Button variant="danger-outline" disabled={revoke.isPending} onClick={handleConfirm}>
                {revoke.isPending ? 'Revoking…' : 'Revoke'}
              </Button>
              <Button variant="outline" disabled={revoke.isPending} onClick={onClose}>
                Cancel
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
