import { mutationOptions } from '@/services/query-client/mutation-options';
import { publishAgreement, type PublishAgreementInput } from './agreement-publish';
import { agreementQueries } from './agreement-queries';

/** Sibling module to `agreement-publish.ts` on purpose, so `vi.mock`-ing it still intercepts the `mutationFn` call. */
export const agreementMutations = {
  publish: () =>
    mutationOptions({
      mutationFn: (input: PublishAgreementInput) => publishAgreement(input),
      meta: {
        invalidates: (published) => [
          agreementQueries.lists(),
          agreementQueries.detailsFor(published.key),
        ],
      },
    }),
};
