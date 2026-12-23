import { useId, type ReactElement } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { organizationSettingsMutations } from '@/api/organization-settings/organization-settings-mutations';
import { organizationSettingsQueries } from '@/api/organization-settings/organization-settings-queries';
import { Button } from '@/components/ui/Button/Button';
import { TextFormField } from '@/components/ui/form/TextFormField/TextFormField';
import { Loader } from '@/components/ui/Loader/Loader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';
import { NOT_SET } from '@/lib/format-date-time';
import { useAccess } from '@/lib/use-access';

const addressSchema = z.object({ generalNotificationUrl: z.string().trim() });

type AddressValues = z.infer<typeof addressSchema>;

interface AddressFormProps {
  address: string | null;
}

function AddressForm({ address }: AddressFormProps): ReactElement {
  const inputId = useId();
  const queryClient = useQueryClient();
  const saveMutation = useMutation(organizationSettingsMutations.setGeneralNotificationUrl());
  const saved = address ?? '';
  const { control, handleSubmit, reset, formState } = useForm<AddressValues>({
    // A refetched address replaces the saved one; an edit in progress is kept.
    values: { generalNotificationUrl: saved },
    resetOptions: { keepDirtyValues: true },
    resolver: zodResolver(addressSchema),
  });

  // `resetOptions` applies to every `reset`, so the form's own resets opt out of keeping edits.
  const resetAddress = (value: string) =>
    reset({ generalNotificationUrl: value }, { keepDirtyValues: false });

  const submit = handleSubmit((values) => {
    // An empty field clears the address.
    const next = values.generalNotificationUrl === '' ? null : values.generalNotificationUrl;
    saveMutation.mutate(next, {
      onSuccess: (settings) => {
        queryClient.setQueryData(organizationSettingsQueries.settings().queryKey, settings);
        resetAddress(settings.generalNotificationUrl ?? '');
        showSuccessToast('Notification address saved');
      },
      onError: (error) => showErrorToast('Notification address not saved', error.message),
    });
  });

  const actionsDisabled = !formState.isDirty || saveMutation.isPending;

  return (
    <form onSubmit={submit} noValidate className="flex max-w-2xl flex-col gap-4">
      <TextFormField
        control={control}
        name="generalNotificationUrl"
        controlId={inputId}
        label="General notification address"
        disabled={saveMutation.isPending}
      />
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={actionsDisabled}>
          {saveMutation.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="quiet"
          disabled={actionsDisabled}
          onClick={() => resetAddress(saved)}
        >
          Discard changes
        </Button>
      </div>
    </form>
  );
}

/** Loads the general notification address; mounted only inside the `settings:read` gate, so the query never fires without it. An operator with `settings:write` can change it. */
export function NotificationsSection(): ReactElement {
  const { can } = useAccess();
  const {
    data: settings,
    isPending,
    error,
    refetch,
  } = useQuery(organizationSettingsQueries.settings());

  let content: ReactElement;

  if (isPending) {
    content = <Loader label="Loading the notification address…" />;
  } else if (error || !settings) {
    content = (
      <LoadFailure
        layout="section"
        error={error}
        subject="the notification address"
        onRetry={() => refetch()}
      />
    );
  } else if (can('settings:write')) {
    content = <AddressForm address={settings.generalNotificationUrl} />;
  } else {
    content = (
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography variant="caps-tiny" className="text-fg-3">
          General notification address
        </Typography>
        <Typography variant="body-sm" className="text-fg-1">
          {settings.generalNotificationUrl ?? NOT_SET}
        </Typography>
      </div>
    );
  }

  return (
    <section aria-labelledby="organization-notifications-heading" className="flex flex-col gap-3">
      <Typography
        variant="caps-tiny"
        as="h2"
        id="organization-notifications-heading"
        className="text-fg-3"
      >
        Notifications
      </Typography>
      {content}
    </section>
  );
}
