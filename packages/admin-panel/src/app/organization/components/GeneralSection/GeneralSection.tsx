import { useId, type ReactElement } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { organizationMutations } from '@/api/organization/organization-mutations';
import { Button } from '@/components/ui/Button/Button';
import { TextFormField } from '@/components/ui/form/TextFormField/TextFormField';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';

export interface GeneralSectionProps {
  organization: { id: string; name: string };
  /** True when the operator holds `organization:update`; otherwise name and ID are shown as text. */
  canRename: boolean;
}

const renameSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.') });

type RenameValues = z.infer<typeof renameSchema>;

/** The organization's name and ID; an operator with `organization:update` can rename it. */
export function GeneralSection({ organization, canRename }: GeneralSectionProps): ReactElement {
  const inputId = useId();
  const renameMutation = useMutation(organizationMutations.rename());
  const { control, handleSubmit, reset, formState } = useForm<RenameValues>({
    // A refetched name replaces the saved one; an edit in progress is kept.
    values: { name: organization.name },
    resetOptions: { keepDirtyValues: true },
    resolver: zodResolver(renameSchema),
  });

  // `resetOptions` applies to every `reset`, so the form's own resets opt out of keeping edits.
  const resetName = (name: string) => reset({ name }, { keepDirtyValues: false });

  const submit = handleSubmit((values) => {
    renameMutation.mutate(
      { organizationId: organization.id, name: values.name },
      {
        onSuccess: () => {
          resetName(values.name);
          showSuccessToast('Organization renamed');
        },
        onError: (error) => showErrorToast('Organization not renamed', error.message),
      },
    );
  });

  const actionsDisabled = !formState.isDirty || renameMutation.isPending;

  const idRow = (
    <div className="flex flex-col gap-2">
      <Typography variant="caps-tiny" className="text-fg-3">
        Organization ID
      </Typography>
      <Typography variant="mono" className="text-fg-2">
        {organization.id}
      </Typography>
    </div>
  );

  if (!canRename) {
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Typography variant="caps-tiny" className="text-fg-3">
            Name
          </Typography>
          <Typography variant="body-sm" className="text-fg-1">
            {organization.name}
          </Typography>
        </div>
        {idRow}
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex max-w-2xl flex-col gap-4">
      <TextFormField
        control={control}
        name="name"
        controlId={inputId}
        label="Name"
        disabled={renameMutation.isPending}
      />
      {idRow}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={actionsDisabled}>
          {renameMutation.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="quiet"
          disabled={actionsDisabled}
          onClick={() => resetName(organization.name)}
        >
          Discard changes
        </Button>
      </div>
    </form>
  );
}
