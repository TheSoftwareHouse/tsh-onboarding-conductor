import { countActiveFilters } from '@/lib/count-active-filters';
import type { AdminCustomersSearchValues } from './admin-customers-search-params';

/** Rows requested per page; the design draws no page-size control, so this never varies. */
export const CUSTOMERS_PAGE_SIZE = 20;

/** Longest search the endpoint accepts, mirroring its `MaxLength(255)`. */
export const CUSTOMER_SEARCH_MAX_LENGTH = 255;

/** Raw, uncommitted filter control values as entered by the operator. */
export interface AdminCustomerFilters {
  search: string;
}

/** Draft filter control values reset to "no criteria applied". Frozen: every consumer shares it. */
export const DEFAULT_ADMIN_CUSTOMER_FILTERS: AdminCustomerFilters = Object.freeze({
  search: '',
});

/** How many criteria narrow the list, which is the number the filter band reports. */
export function countActiveAdminCustomerFilters(state: AdminCustomersSearchValues): number {
  return countActiveFilters(state, ['page']);
}
