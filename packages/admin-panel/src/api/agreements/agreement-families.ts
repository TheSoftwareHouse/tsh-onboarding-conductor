import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { createPaginatedResponseSchema } from '@/services/api/paginated-response';
import type { PaginationWindow } from '@/lib/pagination';

/** The agreements resource root; the versions and workflows endpoints sit under `/:key`. */
export const ADMIN_AGREEMENTS_ENDPOINT = '/v1/admin/agreements';

/** Agreement types the engine accepts, mirroring `AGREEMENT_TYPES` in `agreement.types.ts`. */
export const AGREEMENT_TYPES = ['terms_and_conditions', 'privacy_notice'] as const;

export type AgreementType = (typeof AGREEMENT_TYPES)[number];

const agreementFamilySchema = z.object({
  key: z.string(),
  type: z.enum(AGREEMENT_TYPES),
  currentVersion: z.number().int().positive().nullable(),
  versionCount: z.number().int().nonnegative(),
  usedByCount: z.number().int().nonnegative(),
  lastPublishedAt: z.string().nullable(),
});

const paginatedAgreementFamiliesResponseSchema =
  createPaginatedResponseSchema(agreementFamilySchema);

/** One agreement family as the admin agreements list reports it. */
export type AgreementFamily = z.infer<typeof agreementFamilySchema>;

/** One page of agreement families together with the window the endpoint reported. */
export interface AgreementFamiliesPage {
  records: AgreementFamily[];
  pagination: PaginationWindow;
}

/** The endpoint's supported query keys; every criterion is `null` when absent. */
export interface AgreementFamilyQueryFilters {
  page: number;
  limit: number;
  search: string | null;
  type: AgreementType | null;
}

/** Fetches one page of the agreement family list, validated against the Zod schema. */
export async function fetchAgreementFamilies(
  filters: AgreementFamilyQueryFilters,
): Promise<AgreementFamiliesPage> {
  let response;
  try {
    response = await httpClient.get<unknown>(ADMIN_AGREEMENTS_ENDPOINT, { params: filters });
  } catch (cause) {
    throw toApiError(cause, 'agreements');
  }

  const parsed = paginatedAgreementFamiliesResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    throw invalidPayloadError('Response contains a malformed agreement family.');
  }

  return { records: parsed.data.items, pagination: parsed.data.meta.pagination };
}
