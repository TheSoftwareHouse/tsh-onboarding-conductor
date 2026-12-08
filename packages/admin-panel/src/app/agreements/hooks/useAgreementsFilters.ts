import { useCallback, useMemo } from 'react';
import { useQueryStates } from 'nuqs';
import type { AgreementFamilyQueryFilters } from '@/api/agreements/agreement-families';
import { DEFAULT_PAGE } from '@/lib/pagination';
import { DEFAULT_AGREEMENT_FILTERS, type AgreementFilters } from '../utils/filter-agreements';
import {
  agreementsSearchParams,
  toAgreementFilters,
  toAgreementQueryFilters,
  toAgreementsSearchValues,
  type AgreementsSearchValues,
} from '../utils/agreements-search-params';

export interface UseAgreementsFiltersResult {
  /** Ready for `agreementQueries.list`: the fixed page size, every other criterion `null` when absent. */
  filters: AgreementFamilyQueryFilters;
  /** The last committed filters, in the shape the panel's controls read. */
  appliedFilters: AgreementFilters;
  /** The committed criteria as the URL states them, for the "N active" count. */
  appliedSearchValues: AgreementsSearchValues;
  /** Commits new filters as the applied set on the first page. */
  applyFilters: (filters: AgreementFilters) => void;
  /** Moves to another page of the already committed filters. */
  goToPage: (page: number) => void;
  /** Commits the default (unfiltered) set on the first page. */
  resetFilters: () => void;
}

/** Owns the committed filters and page in the URL; applying criteria always returns to page 1. */
export function useAgreementsFilters(): UseAgreementsFiltersResult {
  // `shallow: false` is load-bearing: without it `useLocation()` goes stale. See ADR 0018.
  const [state, setState] = useQueryStates(agreementsSearchParams, {
    history: 'replace',
    shallow: false,
  });

  const filters = useMemo(() => toAgreementQueryFilters(state), [state]);
  const appliedFilters = useMemo(() => toAgreementFilters(state), [state]);

  const commit = useCallback(
    (nextFilters: AgreementFilters, page: number): void => {
      setState(toAgreementsSearchValues(nextFilters, page));
    },
    [setState],
  );

  const applyFilters = useCallback(
    (nextFilters: AgreementFilters): void => commit(nextFilters, DEFAULT_PAGE),
    [commit],
  );

  const goToPage = useCallback(
    (page: number): void => commit(appliedFilters, page),
    [appliedFilters, commit],
  );

  const resetFilters = useCallback(
    (): void => commit(DEFAULT_AGREEMENT_FILTERS, DEFAULT_PAGE),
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
