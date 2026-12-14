import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LocalRecord,
  OrganizationSettings,
} from '@/api/organization-settings/organization-settings';
import { organizationSettingsMutations } from '@/api/organization-settings/organization-settings-mutations';
import { organizationSettingsQueries } from '@/api/organization-settings/organization-settings-queries';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { ApiError } from '@/services/api/api-error';

export const LOCAL_RECORD_SAVED_TITLE = 'Customer data setting saved';
export const UNABLE_TO_SAVE_LOCAL_RECORD_TITLE = 'Unable to save the customer data setting';

export interface UseLocalRecordSettingResult {
  settings: OrganizationSettings | undefined;
  isPending: boolean;
  error: ApiError | null;
  refetch: () => void;
  saving: boolean;
  setLocalRecord: (value: LocalRecord) => Promise<void>;
}

/**
 * Owns the organization-settings query and the write to it. A write seeds the cache with the
 * settings the PATCH answered with, and its outcome is reported as a toast.
 */
export function useLocalRecordSetting(): UseLocalRecordSettingResult {
  const queryClient = useQueryClient();
  const { data, isPending, error, refetch } = useQuery(organizationSettingsQueries.settings());
  const { mutateAsync, isPending: saving } = useMutation(
    organizationSettingsMutations.setLocalRecord(),
  );

  const setLocalRecord = useCallback(
    async (value: LocalRecord): Promise<void> => {
      try {
        const settings = await mutateAsync(value);
        queryClient.setQueryData(organizationSettingsQueries.settings().queryKey, settings);
        showSuccessToast(LOCAL_RECORD_SAVED_TITLE);
      } catch (cause) {
        const failure = cause instanceof ApiError ? cause : new ApiError('Request failed.');
        showErrorToast(UNABLE_TO_SAVE_LOCAL_RECORD_TITLE, failure.message);
      }
    },
    [mutateAsync, queryClient],
  );

  return { settings: data, isPending, error, refetch, saving, setLocalRecord };
}
