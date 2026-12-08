import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { createPaginatedResponseSchema } from '@/services/api/paginated-response';
import type { PaginationWindow } from '@/lib/pagination';
import { ADMIN_AGREEMENTS_ENDPOINT } from './agreement-families';

const agreementWorkflowSchema = z.object({
  workflowId: z.string(),
  name: z.string().nullable(),
  revisions: z.array(
    z.object({
      version: z.number().int().positive(),
      status: z.enum(['draft', 'published']),
      step: z.string().nullable(),
    }),
  ),
});

const paginatedAgreementWorkflowsResponseSchema =
  createPaginatedResponseSchema(agreementWorkflowSchema);

/** One workflow that requires the agreement, with the revisions that declare it. */
export type AgreementWorkflow = z.infer<typeof agreementWorkflowSchema>;

/** One page of the workflows referencing an agreement together with the window the endpoint reported. */
export interface AgreementWorkflowsPage {
  records: AgreementWorkflow[];
  pagination: PaginationWindow;
}

/** Fetches one page of the workflows that require an agreement, by workflow id. */
export async function fetchAgreementWorkflows(
  key: string,
  page: number,
  limit: number,
): Promise<AgreementWorkflowsPage> {
  let response;
  try {
    response = await httpClient.get<unknown>(
      `${ADMIN_AGREEMENTS_ENDPOINT}/${encodeURIComponent(key)}/workflows`,
      { params: { page, limit } },
    );
  } catch (cause) {
    throw toApiError(cause, 'agreements');
  }

  const parsed = paginatedAgreementWorkflowsResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    throw invalidPayloadError('Response contains a malformed agreement workflow.');
  }

  return { records: parsed.data.items, pagination: parsed.data.meta.pagination };
}
