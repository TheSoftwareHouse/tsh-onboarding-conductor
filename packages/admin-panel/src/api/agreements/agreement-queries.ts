import { queryOptions } from '@tanstack/react-query';
import { fetchAgreementFamilies, type AgreementFamilyQueryFilters } from './agreement-families';
import { fetchAgreementVersions } from './agreement-versions';
import { fetchAgreementWorkflows } from './agreement-workflows';

/** Sibling module to the fetchers on purpose, so `vi.mock`-ing one still intercepts its `queryFn`. */
export const agreementQueries = {
  all: () => ['agreements'] as const,
  lists: () => [...agreementQueries.all(), 'list'] as const,
  list: (filters: AgreementFamilyQueryFilters) =>
    queryOptions({
      queryKey: [...agreementQueries.lists(), filters],
      queryFn: () => fetchAgreementFamilies(filters),
    }),
  details: () => [...agreementQueries.all(), 'details'] as const,
  /** One agreement's reads — versions and workflows pages — so one invalidation covers them all. */
  detailsFor: (key: string) => [...agreementQueries.details(), key] as const,
  versions: (key: string, page: number, limit: number) =>
    queryOptions({
      queryKey: [...agreementQueries.detailsFor(key), 'versions', page, limit],
      queryFn: () => fetchAgreementVersions(key, page, limit),
    }),
  workflows: (key: string, page: number, limit: number) =>
    queryOptions({
      queryKey: [...agreementQueries.detailsFor(key), 'workflows', page, limit],
      queryFn: () => fetchAgreementWorkflows(key, page, limit),
    }),
};
