import { queryOptions } from '@tanstack/react-query';
import { fetchAdminCustomers, type AdminCustomerQueryFilters } from './admin-customers';

export const customerQueries = {
  all: () => ['customers'] as const,
  lists: () => [...customerQueries.all(), 'list'] as const,
  list: (filters: AdminCustomerQueryFilters) =>
    queryOptions({
      queryKey: [...customerQueries.lists(), filters],
      queryFn: () => fetchAdminCustomers(filters),
    }),
};
