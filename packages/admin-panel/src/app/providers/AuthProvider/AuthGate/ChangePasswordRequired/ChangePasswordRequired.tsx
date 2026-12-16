import type { ReactElement } from 'react';
import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { sessionQueries } from '@/api/session/session-queries';
import { Button } from '@/components/ui/Button/Button';
import { SecretFormField } from '@/components/ui/form/SecretFormField/SecretFormField';
import { showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { Typography } from '@/components/ui/Typography/Typography';
import { authClient } from '@/services/auth/auth-client';
import { AuthShell } from '../AuthShell/AuthShell';

const MIN_PASSWORD_LENGTH = 8;

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter the password you signed in with.'),
    newPassword: z
      .string()
      .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`),
    confirmPassword: z.string(),
  })
  .refine((values) => values.newPassword === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'The passwords do not match.',
  })
  .refine((values) => values.newPassword !== values.currentPassword, {
    path: ['newPassword'],
    message: 'Choose a password different from the current one.',
  });

type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

/**
 * Shown instead of the panel to an operator who signed in with a password they did not choose,
 * the seeded superadmin's (ADR 0074): the engine refuses everything else until it is replaced.
 */
export function ChangePasswordRequired(): ReactElement {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const {
    control,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<ChangePasswordValues>({
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    resolver: zodResolver(changePasswordSchema),
  });

  const submit = handleSubmit(async ({ currentPassword, newPassword }) => {
    setFailure(null);
    const { error } = await authClient.changePassword({ currentPassword, newPassword });
    if (error) {
      setFailure(error.message ?? 'The password could not be changed.');
      return;
    }
    showSuccessToast('Password changed');
    // The gate re-reads the access, which no longer asks for the change, and mounts the panel.
    await queryClient.invalidateQueries({ queryKey: sessionQueries.all() });
  });

  return (
    <AuthShell>
      <div className="flex w-full max-w-110 flex-col gap-8 border border-border-hair bg-bg-page p-10">
        <div className="flex flex-col gap-2">
          <Typography variant="h5" as="h1">
            Change your password
          </Typography>
          <Typography variant="body-md" className="text-fg-3">
            You signed in with a password set in the deployment&apos;s configuration. Choose your
            own before you continue.
          </Typography>
        </div>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <SecretFormField
            autoComplete="current-password"
            control={control}
            name="currentPassword"
            controlId="change-current-password"
            label="Current password"
            revealLabel="current password"
            isRequired
          />
          <SecretFormField
            autoComplete="new-password"
            control={control}
            name="newPassword"
            controlId="change-new-password"
            label="New password"
            revealLabel="new password"
            isRequired
          />
          <SecretFormField
            autoComplete="new-password"
            control={control}
            name="confirmPassword"
            controlId="change-confirm-password"
            label="Confirm password"
            revealLabel="confirmed password"
            isRequired
          />
          {failure ? (
            <Typography variant="body-sm" className="text-tsh-red" role="alert">
              {failure}
            </Typography>
          ) : null}
          <Button type="submit" variant="primary" size="xl" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Change password'}
          </Button>
        </form>
        <Button variant="outline" onClick={() => void authClient.signOut()}>
          Sign out
        </Button>
      </div>
    </AuthShell>
  );
}
