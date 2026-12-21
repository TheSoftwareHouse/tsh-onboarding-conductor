import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';

/** The engine path this module reads and writes, beside the only code that requests it. */
export const SIGNING_SECRET_ENDPOINT = '/v1/admin/organization/signing-secret';

/** What the engine tells about the secret without revealing it: `SigningSecretResponseDto` in `engine.openapi.json`. */
export interface SigningSecretMetadata {
  createdAt: string;
  rotatedAt: string | null;
  /** End of the window in which the previous secret still verifies; null once it has passed. */
  previousExpiresAt: string | null;
}

/** The secret's value, returned only by a reveal: `RevealedSigningSecretResponseDto`. */
export interface RevealedSigningSecret {
  secret: string;
  previousExpiresAt: string | null;
}

const metadataSchema = z.object({
  createdAt: z.string(),
  rotatedAt: z.string().nullable(),
  previousExpiresAt: z.string().nullable(),
});

const revealedSchema = z.object({
  secret: z.string(),
  previousExpiresAt: z.string().nullable(),
});

/** Names the data in `describeRequestFailure`'s role message, so a 403 points at this section. */
const RESOURCE_LABEL = 'the signing secret';

const MALFORMED_MESSAGE = 'Response contains a malformed signing secret.';

function parseMetadata(payload: unknown): SigningSecretMetadata {
  const parsedPayload = metadataSchema.safeParse(payload);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return parsedPayload.data;
}

/** Reads when the organization's signing secret was created and rotated, never its value. */
export async function fetchSigningSecret(): Promise<SigningSecretMetadata> {
  try {
    const response = await httpClient.get<unknown>(SIGNING_SECRET_ENDPOINT);
    return parseMetadata(response.data);
  } catch (cause) {
    throw toApiError(cause, RESOURCE_LABEL);
  }
}

/** Asks for the secret's value; the engine audits every call, so the panel makes it only on demand. */
export async function revealSigningSecret(): Promise<RevealedSigningSecret> {
  const response = await httpClient
    .post<unknown>(`${SIGNING_SECRET_ENDPOINT}/reveal`)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL);
    });
  const parsedPayload = revealedSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return parsedPayload.data;
}

/** Replaces the secret; the previous one keeps verifying until the window the answer reports ends. */
export async function rotateSigningSecret(): Promise<SigningSecretMetadata> {
  const response = await httpClient
    .post<unknown>(`${SIGNING_SECRET_ENDPOINT}/rotate`)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL);
    });
  return parseMetadata(response.data);
}
