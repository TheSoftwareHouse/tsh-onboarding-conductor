import { z } from 'zod';
import { invalidPayloadError, toApiError, type ApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import {
  ADMIN_AGREEMENTS_ENDPOINT,
  AGREEMENT_TYPES,
  type AgreementType,
} from './agreement-families';

/** The engine's 409 code when `expectedVersion` is not the version the publish would produce. */
export const AGREEMENT_VERSION_MISMATCH_CODE = 'AGREEMENT_VERSION_MISMATCH';

/** The engine's 409 code when a concurrent publish of the same key won the version number. */
export const AGREEMENT_VERSION_CONFLICT_CODE = 'AGREEMENT_VERSION_CONFLICT';

const publishedAgreementSchema = z.object({
  id: z.string(),
  key: z.string(),
  type: z.enum(AGREEMENT_TYPES),
  version: z.number().int().positive(),
  publishedAt: z.string(),
});

const versionMismatchBodySchema = z.object({
  code: z.literal(AGREEMENT_VERSION_MISMATCH_CODE),
  key: z.string(),
  expectedVersion: z.number().int(),
  currentVersion: z.number().int().nullable(),
});

/** The version a publish created. */
export type PublishedAgreement = z.infer<typeof publishedAgreementSchema>;

export interface PublishAgreementInput {
  key: string;
  type: AgreementType;
  /** The version this publish must produce; the engine refuses with 409 when the next one differs. */
  expectedVersion: number;
}

export interface AgreementVersionMismatch {
  key: string;
  expectedVersion: number;
  /** The family's current version; `null` when the key has none. */
  currentVersion: number | null;
}

/** The mismatch detail of a 409 AGREEMENT_VERSION_MISMATCH, or `null` for any other failure. */
export function readVersionMismatch(error: ApiError): AgreementVersionMismatch | null {
  const parsed = versionMismatchBodySchema.safeParse(error.body);
  if (!parsed.success) return null;
  const { key, expectedVersion, currentVersion } = parsed.data;
  return { key, expectedVersion, currentVersion };
}

/** Publishes the next version of an agreement family, or version 1 of a new one. */
export async function publishAgreement(input: PublishAgreementInput): Promise<PublishedAgreement> {
  let response;
  try {
    response = await httpClient.post<unknown>(ADMIN_AGREEMENTS_ENDPOINT, input);
  } catch (cause) {
    throw toApiError(cause, 'agreements');
  }

  const parsed = publishedAgreementSchema.safeParse(response.data);
  if (!parsed.success) {
    throw invalidPayloadError('Response contains a malformed published agreement.');
  }
  return parsed.data;
}
