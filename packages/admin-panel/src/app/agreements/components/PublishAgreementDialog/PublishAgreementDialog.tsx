import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import type { AgreementType } from '@/api/agreements/agreement-families';
import { agreementMutations } from '@/api/agreements/agreement-mutations';
import {
  AGREEMENT_VERSION_CONFLICT_CODE,
  AGREEMENT_VERSION_MISMATCH_CODE,
  readVersionMismatch,
  type PublishAgreementInput,
} from '@/api/agreements/agreement-publish';
import { agreementQueries } from '@/api/agreements/agreement-queries';
import { Button } from '@/components/ui/Button/Button';
import { Add, Close } from '@/components/ui/icons';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';
import { ADMIN_ROUTES } from '@/constants/routes';
import { ApiError } from '@/services/api/api-error';
import { newAgreementSchema, type NewAgreementValues } from '../../utils/new-agreement-schema';
import { NewAgreementFields } from './NewAgreementFields';
import { NewVersionSummary } from './NewVersionSummary';

/** Version 1 of a brand-new agreement, or the next version of an existing one. */
export type PublishAgreementDialogProps =
  | { mode: 'newAgreement' }
  | { mode: 'newVersion'; agreementKey: string; type: AgreementType; currentVersion: number };

const DEFAULT_VALUES: NewAgreementValues = { key: '', type: 'terms_and_conditions' };
const FIRST_VERSION = 1;

interface PublishAgreementFormProps {
  dialog: PublishAgreementDialogProps;
  title: string;
  isPending: boolean;
  takenKey: string | null;
  onPublish: (input: PublishAgreementInput) => void;
  onClose: () => void;
}

/** Mounted only while the dialog is open, so closing it discards what was typed. */
function PublishAgreementForm({
  dialog,
  title,
  isPending,
  takenKey,
  onPublish,
  onClose,
}: PublishAgreementFormProps): ReactElement {
  const idPrefix = useId();
  const { control, handleSubmit } = useForm<NewAgreementValues>({
    defaultValues: DEFAULT_VALUES,
    resolver: zodResolver(newAgreementSchema),
  });

  const submit =
    dialog.mode === 'newVersion'
      ? (event: { preventDefault: () => void }): void => {
          event.preventDefault();
          onPublish({
            key: dialog.agreementKey,
            type: dialog.type,
            expectedVersion: dialog.currentVersion + 1,
          });
        }
      : handleSubmit((values) =>
          onPublish({ key: values.key, type: values.type, expectedVersion: FIRST_VERSION }),
        );

  return (
    <form onSubmit={submit} noValidate className="flex flex-col">
      {dialog.mode === 'newVersion' ? (
        <NewVersionSummary
          agreementKey={dialog.agreementKey}
          type={dialog.type}
          currentVersion={dialog.currentVersion}
        />
      ) : (
        <NewAgreementFields
          control={control}
          idPrefix={idPrefix}
          takenKey={takenKey}
          onOpenTaken={onClose}
        />
      )}
      <footer className="flex items-center gap-3 border-t border-border-hair px-6 py-5">
        <Button type="submit" variant="primary" disabled={isPending}>
          {isPending ? 'Publishing…' : title}
        </Button>
        <Button variant="outline" disabled={isPending} onClick={onClose}>
          Cancel
        </Button>
      </footer>
    </form>
  );
}

/** The publish button and the dialog it opens: confirm the next version, or name a new agreement. */
export function PublishAgreementDialog(props: PublishAgreementDialogProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [takenKey, setTakenKey] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const title =
    props.mode === 'newVersion'
      ? `Publish version ${props.currentVersion + 1}`
      : `Publish version ${FIRST_VERSION}`;
  const triggerLabel = props.mode === 'newVersion' ? title : 'New agreement';
  const heading = props.mode === 'newVersion' ? title : 'New agreement';

  const publishMutation = useMutation({
    ...agreementMutations.publish(),
    onSuccess: (published) => {
      showSuccessToast(`Published ${published.key} v${published.version}`);
      setOpen(false);
      if (props.mode === 'newAgreement') {
        void navigate(ADMIN_ROUTES.agreements.details(published.key));
      }
    },
    onError: (error, variables) => {
      // A mismatch, or a concurrent publish that won the same version number.
      const lostRace =
        error instanceof ApiError &&
        ((error.code === AGREEMENT_VERSION_MISMATCH_CODE && readVersionMismatch(error) !== null) ||
          error.code === AGREEMENT_VERSION_CONFLICT_CODE);

      if (lostRace && props.mode === 'newAgreement') {
        setTakenKey(variables.key);
        return;
      }
      if (lostRace) {
        showErrorToast(
          'Could not publish',
          `Someone published ${variables.key} first. Review the new version, then publish again.`,
        );
        setOpen(false);
        void queryClient.invalidateQueries({ queryKey: agreementQueries.lists() });
        void queryClient.invalidateQueries({
          queryKey: agreementQueries.detailsFor(variables.key),
        });
        return;
      }
      showErrorToast('Could not publish the agreement', error.message);
    },
  });

  const handleOpenChange = (next: boolean): void => {
    if (publishMutation.isPending) return;
    setOpen(next);
    if (next) setTakenKey(null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger render={<Button variant="primary" className="gap-2" />}>
        <Add aria-hidden className="size-4.5" />
        {triggerLabel}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-tsh-black/35" />
        <Dialog.Viewport className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto px-6 py-16">
          <Dialog.Popup className="w-full max-w-160 border border-border-strong bg-bg-page">
            <header className="flex items-start justify-between gap-6 border-b border-border-hair p-6">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Typography variant="caps-tiny" className="text-fg-4">
                  Agreements
                </Typography>
                <Dialog.Title
                  render={<Typography variant="h6" as="h2" className="wrap-anywhere" />}
                >
                  {heading}
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label="Close"
                disabled={publishMutation.isPending}
                className="cursor-pointer text-fg-3 hover:text-fg-1"
              >
                <Close aria-hidden className="size-6" />
              </Dialog.Close>
            </header>
            <PublishAgreementForm
              dialog={props}
              title={title}
              isPending={publishMutation.isPending}
              takenKey={takenKey}
              onPublish={(input) => publishMutation.mutate(input)}
              onClose={() => handleOpenChange(false)}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
