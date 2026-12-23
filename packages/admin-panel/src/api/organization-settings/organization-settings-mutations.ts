import { mutationOptions } from '@/services/query-client/mutation-options';
import { updateOrganizationSettings, type LocalRecord } from './organization-settings';

/** Sibling module to `organization-settings.ts` on purpose, so `vi.mock('@/api/organization-settings/organization-settings')` still intercepts the cross-module `mutationFn` call. */
export const organizationSettingsMutations = {
  setLocalRecord: () =>
    mutationOptions({
      mutationFn: (localRecord: LocalRecord) => updateOrganizationSettings({ localRecord }),
    }),
  setGeneralNotificationUrl: () =>
    mutationOptions({
      mutationFn: (generalNotificationUrl: string | null) =>
        updateOrganizationSettings({ generalNotificationUrl }),
    }),
};
