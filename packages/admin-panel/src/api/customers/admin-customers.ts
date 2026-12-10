import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { createPaginatedResponseSchema } from '@/services/api/paginated-response';
import type { PaginationWindow } from '@/lib/pagination';

/** The admin customers list endpoint. */
export const ADMIN_CUSTOMERS_ENDPOINT = '/v1/admin/customers';

const adminCustomerSchema = z.object({
  id: z.string(),
  externalId: z.string().nullable(),
  createdAt: z.string(),
  latestOnboarding: z
    .object({
      id: z.string(),
      // Any non-empty status, as the onboardings client accepts: a status the panel does not know yet
      // renders as its raw label instead of failing the whole page.
      status: z.string().min(1),
      createdAt: z.string(),
    })
    .nullable(),
});

const paginatedAdminCustomersResponseSchema = createPaginatedResponseSchema(adminCustomerSchema);

/** One customer as the admin customers list reports it. */
export interface AdminCustomer {
  id: string;
  externalId: string | null;
  createdAt: string;
  /** The customer's newest onboarding, whatever its status; `null` when it has none. */
  latestOnboarding: { id: string; status: string; createdAt: string } | null;
}

/** One page of customers together with the window the endpoint reported. */
export interface AdminCustomersPage {
  records: AdminCustomer[];
  pagination: PaginationWindow;
}

/** The endpoint's supported query keys; `search` is `null` when absent. See ADR 0018. */
export interface AdminCustomerQueryFilters {
  page: number;
  limit: number;
  search: string | null;
}

/** Projects a validated record onto exactly the fields the table renders. */
function projectAdminCustomer(record: z.infer<typeof adminCustomerSchema>): AdminCustomer {
  return {
    id: record.id,
    externalId: record.externalId,
    createdAt: record.createdAt,
    latestOnboarding: record.latestOnboarding && {
      id: record.latestOnboarding.id,
      status: record.latestOnboarding.status,
      createdAt: record.latestOnboarding.createdAt,
    },
  };
}

/** Fetches one page of the admin customer list, validated against the Zod schema. A `null` param is dropped by axios. */
export async function fetchAdminCustomers(
  filters: AdminCustomerQueryFilters,
): Promise<AdminCustomersPage> {
  let response;
  try {
    response = await httpClient.get<unknown>(ADMIN_CUSTOMERS_ENDPOINT, { params: filters });
  } catch (cause) {
    throw toApiError(cause, 'customers');
  }

  const parsedPayload = paginatedAdminCustomersResponseSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError('Response contains a malformed customer.');
  }

  return {
    records: parsedPayload.data.items.map(projectAdminCustomer),
    pagination: parsedPayload.data.meta.pagination,
  };
}
