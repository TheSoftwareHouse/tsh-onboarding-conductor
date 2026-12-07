import { queryOptions } from '@tanstack/react-query';
import { fetchAdminCustomers, type AdminCustomerQueryFilters } from './admin-customers';
import {
  fetchAdminCustomer,
  fetchCustomerAgreements,
  fetchCustomerData,
  fetchCustomerOnboardings,
} from './admin-customer-details';

export const customerQueries = {
  all: () => ['customers'] as const,
  lists: () => [...customerQueries.all(), 'list'] as const,
  list: (filters: AdminCustomerQueryFilters) =>
    queryOptions({
      queryKey: [...customerQueries.lists(), filters],
      queryFn: () => fetchAdminCustomers(filters),
    }),
  details: () => [...customerQueries.all(), 'detail'] as const,
  detail: (customerId: string) =>
    queryOptions({
      queryKey: [...customerQueries.details(), customerId],
      queryFn: () => fetchAdminCustomer(customerId),
    }),
  onboardings: (customerId: string) =>
    queryOptions({
      queryKey: [...customerQueries.details(), customerId, 'onboardings'],
      queryFn: () => fetchCustomerOnboardings(customerId),
    }),
  agreements: (customerId: string) =>
    queryOptions({
      queryKey: [...customerQueries.details(), customerId, 'agreements'],
      queryFn: () => fetchCustomerAgreements(customerId),
    }),
  /** Collected personal data: never kept after unmount, never served stale. Every fetch is audited. */
  data: (customerId: string) =>
    queryOptions({
      queryKey: [...customerQueries.details(), customerId, 'data'],
      queryFn: () => fetchCustomerData(customerId),
      gcTime: 0,
      staleTime: 0,
    }),
};
