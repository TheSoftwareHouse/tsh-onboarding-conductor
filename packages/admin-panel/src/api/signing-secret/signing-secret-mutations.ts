import { mutationOptions } from '@/services/query-client/mutation-options';
import { revealSigningSecret, rotateSigningSecret } from './signing-secret';
import { signingSecretQueries } from './signing-secret-queries';

/**
 * Sibling module to `signing-secret.ts` on purpose, so `vi.mock('@/api/signing-secret/signing-secret')`
 * still intercepts the cross-module `mutationFn` calls. `reveal` resolves with the value for the
 * caller alone and refreshes nothing: it changes no metadata.
 */
export const signingSecretMutations = {
  reveal: () => mutationOptions({ mutationFn: () => revealSigningSecret() }),
  rotate: () =>
    mutationOptions({
      mutationFn: () => rotateSigningSecret(),
      meta: { awaits: () => [signingSecretQueries.all()] as const },
    }),
};
