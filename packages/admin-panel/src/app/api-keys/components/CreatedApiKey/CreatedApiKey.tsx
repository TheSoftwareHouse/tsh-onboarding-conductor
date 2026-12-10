import type { ReactElement } from 'react';
import type { CreatedApiKey as CreatedApiKeyValue } from '@/api/api-keys/api-keys';
import { Button } from '@/components/ui/Button/Button';
import { Callout } from '@/components/ui/Callout/Callout';
import { Input } from '@/components/ui/Input/Input';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';

export interface CreatedApiKeyProps {
  apiKey: CreatedApiKeyValue;
  onDismiss: () => void;
}

/** A new key's value, the one time it is shown. The parent's state holds it; dismissing drops it. */
export function CreatedApiKey({ apiKey, onDismiss }: CreatedApiKeyProps): ReactElement {
  const handleCopy = (): void => {
    // `navigator.clipboard` is missing outside a secure context.
    if (navigator.clipboard === undefined) {
      showErrorToast('Unable to copy the key:', 'The clipboard is unavailable.');
      return;
    }
    navigator.clipboard.writeText(apiKey.key).then(
      () => showSuccessToast('Key copied.'),
      (failure: unknown) =>
        showErrorToast(
          'Unable to copy the key:',
          failure instanceof Error ? failure.message : 'The clipboard is unavailable.',
        ),
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <Callout variant="notice" role="status">
        Copy this key now. It will not be shown again.
      </Callout>
      <div className="flex flex-wrap items-center gap-4">
        <div className="w-160 max-w-full">
          <Input
            font="mono"
            readOnly
            aria-label={`Value of ${apiKey.name ?? 'the new key'}`}
            autoComplete="off"
            value={apiKey.key}
          />
        </div>
        <Button variant="secondary" onClick={handleCopy}>
          Copy
        </Button>
        <Button variant="primary" onClick={onDismiss}>
          Done
        </Button>
      </div>
    </div>
  );
}
