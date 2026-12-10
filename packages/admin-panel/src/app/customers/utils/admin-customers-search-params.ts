import type { inferParserType } from 'nuqs';
import { parseAsPageNumber, parseAsTrimmedString, trimmedOrNull } from '@/lib/search-params';
import type { AdminCustomerQueryFilters } from '@/api/customers/admin-customers';
import { CUSTOMERS_PAGE_SIZE, type AdminCustomerFilters } from './filter-admin-customers';

/** One nuqs parser per URL key; see ADR 0018 for the per-key fallback behaviour. */
export const adminCustomersSearchParams = {
  search: parseAsTrimmedString,
  page: parseAsPageNumber,
};

/** State `useQueryStates(adminCustomersSearchParams, ...)` reads and writes. */
export type AdminCustomersSearchValues = inferParserType<typeof adminCustomersSearchParams>;

/** Filters as the URL states them, owning the `?? ''` the panel's controls need. */
export function toAdminCustomerFilters(state: AdminCustomersSearchValues): AdminCustomerFilters {
  return { search: state.search ?? '' };
}

/** Shared by the hook's commit path, so a committed URL is always built the same way. */
export function toAdminCustomersSearchValues(
  filters: AdminCustomerFilters,
  page: number,
): AdminCustomersSearchValues {
  return { search: trimmedOrNull(filters.search), page };
}

/** The committed set, ready for `customerQueries.list`: the fixed page size, the rest as the URL states them. */
export function toAdminCustomerQueryFilters(
  state: AdminCustomersSearchValues,
): AdminCustomerQueryFilters {
  return { page: state.page, limit: CUSTOMERS_PAGE_SIZE, search: state.search };
}
