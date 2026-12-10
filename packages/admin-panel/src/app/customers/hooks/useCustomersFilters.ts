import { useCallback, useMemo } from 'react';
import { useQueryStates } from 'nuqs';
import type { AdminCustomerQueryFilters } from '@/api/customers/admin-customers';
import { DEFAULT_PAGE } from '@/lib/pagination';
import {
  DEFAULT_ADMIN_CUSTOMER_FILTERS,
  type AdminCustomerFilters,
} from '../utils/filter-admin-customers';
import {
  adminCustomersSearchParams,
  toAdminCustomerFilters,
  toAdminCustomerQueryFilters,
  toAdminCustomersSearchValues,
  type AdminCustomersSearchValues,
} from '../utils/admin-customers-search-params';

export interface UseCustomersFiltersResult {
  /** Ready for `customerQueries.list`: the fixed page size, `search` `null` when absent. */
  filters: AdminCustomerQueryFilters;
  /** The last committed filters, in the shape the panel's controls read. */
  appliedFilters: AdminCustomerFilters;
  /** The committed criteria as the URL states them, for the "N active" count. */
  appliedSearchValues: AdminCustomersSearchValues;
  /** Commits new filters as the applied set on the first page. */
  applyFilters: (filters: AdminCustomerFilters) => void;
  /** Moves to another page of the already committed filters. */
  goToPage: (page: number) => void;
  /** Commits the default (unfiltered) set on the first page. */
  resetFilters: () => void;
}

/** Owns the committed filters and page in the URL; applying criteria always returns to page 1. */
export function useCustomersFilters(): UseCustomersFiltersResult {
  // `shallow: false` is load-bearing: without it `useLocation()` goes stale. See ADR 0018.
  const [state, setState] = useQueryStates(adminCustomersSearchParams, {
    history: 'replace',
    shallow: false,
  });

  const filters = useMemo(() => toAdminCustomerQueryFilters(state), [state]);
  const appliedFilters = useMemo(() => toAdminCustomerFilters(state), [state]);

  const commit = useCallback(
    (nextFilters: AdminCustomerFilters, page: number): void => {
      setState(toAdminCustomersSearchValues(nextFilters, page));
    },
    [setState],
  );

  const applyFilters = useCallback(
    (nextFilters: AdminCustomerFilters): void => commit(nextFilters, DEFAULT_PAGE),
    [commit],
  );

  const goToPage = useCallback(
    (page: number): void => commit(appliedFilters, page),
    [appliedFilters, commit],
  );

  const resetFilters = useCallback(
    (): void => commit(DEFAULT_ADMIN_CUSTOMER_FILTERS, DEFAULT_PAGE),
    [commit],
  );

  return {
    filters,
    appliedFilters,
    appliedSearchValues: state,
    applyFilters,
    goToPage,
    resetFilters,
  };
}
