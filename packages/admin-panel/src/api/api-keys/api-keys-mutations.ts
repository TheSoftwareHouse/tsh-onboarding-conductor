import { mutationOptions } from '@/services/query-client/mutation-options';
import { createApiKey, revokeApiKey } from './api-keys';
import { apiKeysQueries } from './api-keys-queries';

// The whole `all` prefix, so the list refreshes whichever organization it was read for.
const refreshApiKeys = () => [apiKeysQueries.all()] as const;

/**
 * Sibling module to `api-keys.ts` on purpose, so `vi.mock('@/api/api-keys/api-keys')` still
 * intercepts the cross-module `mutationFn` calls. `create` resolves with the plain key for the
 * caller alone: the refresh only refetches the list, which never holds it, and nothing writes the
 * result into the query cache.
 */
export const apiKeysMutations = {
  create: () =>
    mutationOptions({
      mutationFn: (variables: { organizationId: string; name: string }) =>
        createApiKey(variables.organizationId, variables.name),
      meta: { awaits: refreshApiKeys },
    }),
  revoke: () =>
    mutationOptions({
      mutationFn: (keyId: string) => revokeApiKey(keyId),
      meta: { awaits: refreshApiKeys },
    }),
};
