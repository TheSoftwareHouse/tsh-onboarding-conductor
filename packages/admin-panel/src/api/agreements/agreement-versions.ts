import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { createPaginatedResponseSchema } from '@/services/api/paginated-response';
import type { PaginationWindow } from '@/lib/pagination';
import { ADMIN_AGREEMENTS_ENDPOINT, AGREEMENT_TYPES } from './agreement-families';

const agreementVersionSchema = z.object({
  id: z.string(),
  key: z.string(),
  type: z.enum(AGREEMENT_TYPES),
  version: z.number().int().positive(),
  publishedAt: z.string(),
  current: z.boolean(),
});

const paginatedAgreementVersionsResponseSchema =
  createPaginatedResponseSchema(agreementVersionSchema);

/** One published version of an agreement family; `current` marks the one new onboardings accept. */
export type AgreementVersion = z.infer<typeof agreementVersionSchema>;

/** One page of an agreement's versions together with the window the endpoint reported. */
export interface AgreementVersionsPage {
  records: AgreementVersion[];
  pagination: PaginationWindow;
}

/** Fetches one page of an agreement's versions, newest first. */
export async function fetchAgreementVersions(
  key: string,
  page: number,
  limit: number,
): Promise<AgreementVersionsPage> {
  let response;
  try {
    response = await httpClient.get<unknown>(
      `${ADMIN_AGREEMENTS_ENDPOINT}/${encodeURIComponent(key)}/versions`,
      { params: { page, limit } },
    );
  } catch (cause) {
    throw toApiError(cause, 'agreements');
  }

  const parsed = paginatedAgreementVersionsResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    throw invalidPayloadError('Response contains a malformed agreement version.');
  }

  return { records: parsed.data.items, pagination: parsed.data.meta.pagination };
}
