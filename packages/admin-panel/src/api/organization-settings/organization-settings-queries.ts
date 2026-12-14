import { queryOptions } from '@tanstack/react-query';
import { fetchOrganizationSettings } from './organization-settings';

/** Sibling module to `organization-settings.ts` on purpose, so `vi.mock('@/api/organization-settings/organization-settings')` still intercepts `settings`'s cross-module `queryFn` call. */
export const organizationSettingsQueries = {
  all: () => ['organization-settings'] as const,
  settings: () =>
    queryOptions({
      queryKey: [...organizationSettingsQueries.all(), 'settings'],
      queryFn: () => fetchOrganizationSettings(),
    }),
};
