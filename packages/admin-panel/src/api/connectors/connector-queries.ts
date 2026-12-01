import { queryOptions } from '@tanstack/react-query';
import { fetchConnectorOptions, fetchConnectors } from './connectors';

/** Sibling module to `connectors.ts` on purpose, so `vi.mock('@/api/connectors/connectors')` still intercepts `list`'s cross-module `queryFn` call. */
export const connectorQueries = {
  /** Every connector read — the settings list and the picker options — so one invalidation covers them. */
  all: () => ['connectors'] as const,
  list: () =>
    queryOptions({
      queryKey: [...connectorQueries.all(), 'list'] as const,
      queryFn: () => fetchConnectors(),
    }),
  options: () =>
    queryOptions({
      queryKey: [...connectorQueries.all(), 'options'] as const,
      queryFn: () => fetchConnectorOptions(),
    }),
};
