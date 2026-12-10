import type { ReactElement } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { apiKeysMutations } from '@/api/api-keys/api-keys-mutations';
import type { CreatedApiKey } from '@/api/api-keys/api-keys';
import { Button } from '@/components/ui/Button/Button';
import { TextFormField } from '@/components/ui/form/TextFormField/TextFormField';
import { showErrorToast } from '@/components/ui/Toast/toast-manager';

const MAX_LABEL_LENGTH = 64;

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a label.')
    .max(MAX_LABEL_LENGTH, `Use at most ${MAX_LABEL_LENGTH} characters.`),
});

type CreateValues = z.infer<typeof createSchema>;

export interface CreateApiKeyFormProps {
  organizationId: string;
  /** Receives the new key, secret included; the caller alone holds it. */
  onCreated: (apiKey: CreatedApiKey) => void;
}

/** Creates an API key for the organization from a label. */
export function CreateApiKeyForm({
  organizationId,
  onCreated,
}: CreateApiKeyFormProps): ReactElement {
  // `gcTime: 0` drops the finished mutation from the cache once `reset()` detaches it; otherwise
  // it would keep the plain key in `state.data` for the default five minutes.
  const create = useMutation({ ...apiKeysMutations.create(), gcTime: 0 });
  const { control, handleSubmit, reset } = useForm<CreateValues>({
    defaultValues: { name: '' },
    resolver: zodResolver(createSchema),
  });

  const submit = handleSubmit(({ name }) => {
    create.mutate(
      { organizationId, name },
      {
        onSuccess: (apiKey) => {
          onCreated(apiKey);
          reset();
          // The mutation would otherwise keep the plain key in `create.data`.
          create.reset();
        },
        onError: (error) => showErrorToast('API key not created', error.message),
      },
    );
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-4">
      <div className="w-80">
        <TextFormField
          control={control}
          name="name"
          controlId="api-key-label"
          label="Label"
          autoComplete="off"
          isRequired
        />
      </div>
      <Button type="submit" variant="primary" disabled={create.isPending}>
        {create.isPending ? 'Creating…' : 'Create key'}
      </Button>
    </form>
  );
}
