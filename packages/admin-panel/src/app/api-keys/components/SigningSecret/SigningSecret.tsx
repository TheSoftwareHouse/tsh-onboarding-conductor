import { useState, type ReactElement } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { signingSecretMutations } from '@/api/signing-secret/signing-secret-mutations';
import { signingSecretQueries } from '@/api/signing-secret/signing-secret-queries';
import { Button } from '@/components/ui/Button/Button';
import { Input } from '@/components/ui/Input/Input';
import { Loader } from '@/components/ui/Loader/Loader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';
import { formatDateTime } from '@/lib/format-date-time';
import { RotateSigningSecretDialog } from '../RotateSigningSecretDialog/RotateSigningSecretDialog';

const MASKED_SECRET = 'whsec_••••••••••••••••';

/** The organization's signing secret: masked, revealed on demand, rotated after confirmation. */
export function SigningSecret(): ReactElement {
  const { data, isPending, error, refetch } = useQuery(signingSecretQueries.metadata());
  // `gcTime: 0` drops the finished mutation once `reset()` detaches it; otherwise it would keep
  // the revealed value in `state.data` for the default five minutes.
  const reveal = useMutation({ ...signingSecretMutations.reveal(), gcTime: 0 });
  // The value lives here and nowhere else: not in the query cache, the URL or storage.
  const [secret, setSecret] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  if (isPending) {
    return <Loader label="Loading the signing secret…" layout="inline" />;
  }

  if (error) {
    return (
      <LoadFailure
        error={error}
        subject="the signing secret"
        layout="section"
        onRetry={() => refetch()}
      />
    );
  }

  const handleReveal = (): void => {
    reveal.mutate(undefined, {
      onSuccess: (revealed) => {
        setSecret(revealed.secret);
        // The mutation would otherwise keep the value in `reveal.data`.
        reveal.reset();
      },
      onError: (failure) => showErrorToast('Signing secret not revealed', failure.message),
    });
  };

  const handleCopy = (): void => {
    // `navigator.clipboard` is missing outside a secure context.
    if (secret === null || navigator.clipboard === undefined) {
      showErrorToast('Unable to copy the secret:', 'The clipboard is unavailable.');
      return;
    }
    navigator.clipboard.writeText(secret).then(
      () => showSuccessToast('Secret copied.'),
      (failure: unknown) =>
        showErrorToast(
          'Unable to copy the secret:',
          failure instanceof Error ? failure.message : 'The clipboard is unavailable.',
        ),
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <div className="w-160 max-w-full">
          <Input
            font="mono"
            readOnly
            aria-label="Signing secret"
            autoComplete="off"
            value={secret ?? MASKED_SECRET}
          />
        </div>
        {secret === null ? (
          <Button variant="secondary" disabled={reveal.isPending} onClick={handleReveal}>
            {reveal.isPending ? 'Revealing…' : 'Reveal'}
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={handleCopy}>
              Copy
            </Button>
            <Button variant="outline" onClick={() => setSecret(null)}>
              Hide
            </Button>
          </>
        )}
        <PermissionGate requires="signingSecret:write" fallback="hidden">
          <Button variant="outline" onClick={() => setRotating(true)}>
            Rotate
          </Button>
        </PermissionGate>
      </div>
      {data.previousExpiresAt === null ? null : (
        <Typography variant="meta" className="text-fg-3">
          Previous secret still valid until {formatDateTime(data.previousExpiresAt)}
        </Typography>
      )}
      <RotateSigningSecretDialog
        open={rotating}
        previousExpiresAt={data.previousExpiresAt}
        onRotated={() => setSecret(null)}
        onClose={() => setRotating(false)}
      />
    </div>
  );
}
