import { queryOptions } from '@tanstack/react-query';
import { listApiKeys } from './api-keys';

/** Sibling module to `api-keys.ts` on purpose, so `vi.mock('@/api/api-keys/api-keys')` still intercepts `list`'s cross-module `queryFn` call. */
export const apiKeysQueries = {
  all: () => ['api-keys'] as const,
  list: (organizationId: string) =>
    queryOptions({
      queryKey: [...apiKeysQueries.all(), 'list', organizationId],
      queryFn: () => listApiKeys(organizationId),
    }),
};
