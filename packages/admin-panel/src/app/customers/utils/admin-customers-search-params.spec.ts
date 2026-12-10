import { describe, expect, it } from 'vitest';
import {
  toAdminCustomerFilters,
  toAdminCustomerQueryFilters,
  toAdminCustomersSearchValues,
} from './admin-customers-search-params';
import { CUSTOMERS_PAGE_SIZE } from './filter-admin-customers';

describe('admin customers search params', () => {
  it('reads an absent search as an empty control value', () => {
    expect(toAdminCustomerFilters({ search: null, page: 1 })).toEqual({ search: '' });
  });

  it('commits a trimmed search and drops a blank one', () => {
    expect(toAdminCustomersSearchValues({ search: '  ext-1 ' }, 2)).toEqual({
      search: 'ext-1',
      page: 2,
    });
    expect(toAdminCustomersSearchValues({ search: '   ' }, 1)).toEqual({ search: null, page: 1 });
  });

  it('builds query filters with the fixed page size', () => {
    expect(toAdminCustomerQueryFilters({ search: 'ext', page: 3 })).toEqual({
      page: 3,
      limit: CUSTOMERS_PAGE_SIZE,
      search: 'ext',
    });
  });
});
