import { queryOptions } from '@tanstack/react-query';
import { fetchSigningSecret } from './signing-secret';

/** Sibling module to `signing-secret.ts` on purpose, so `vi.mock('@/api/signing-secret/signing-secret')` still intercepts `metadata`'s cross-module `queryFn` call. Only metadata is cached: a revealed value never is. */
export const signingSecretQueries = {
  all: () => ['signing-secret'] as const,
  metadata: () =>
    queryOptions({
      queryKey: [...signingSecretQueries.all(), 'metadata'],
      queryFn: () => fetchSigningSecret(),
    }),
};
