import { z } from 'zod';
import { authClient } from '@/services/auth/auth-client';
import { unwrap } from '@/services/auth/unwrap-auth-result';

/**
 * The engine registers a single key configuration. `delete` answers 400 without it, although the
 * plugin's schema marks it optional, so every call names it.
 */
const API_KEY_CONFIG_ID = 'organization';

/** A stored key as the list returns it: never the secret, only a short `start` to recognise it. */
export interface ApiKeySummary {
  id: string;
  name: string | null;
  start: string | null;
  /** False once `/api-key/update` disabled the key: it stays listed but no longer verifies. */
  enabled: boolean;
  createdAt: Date;
}

/** The create response: `key` is the only time the plain value is ever returned. */
export interface CreatedApiKey extends ApiKeySummary {
  key: string;
}

// The routes are called through better-auth's own client, so the panel does not depend on the
// plugin and the workspace keeps one `@better-auth/core`. Only the fields the panel uses are
// projected; zod drops the rest, so a `key` the server sent on a list never reaches the caller.
const apiKeySummarySchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  start: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.coerce.date(),
});

const listApiKeysResponseSchema = z.object({ apiKeys: z.array(apiKeySummarySchema) });

const createdApiKeySchema = apiKeySummarySchema.extend({ key: z.string() });

/** The organization's keys, newest first, as the engine orders them. */
export async function listApiKeys(organizationId: string): Promise<ApiKeySummary[]> {
  const data = await unwrap(
    authClient.$fetch<unknown>('/api-key/list', {
      method: 'GET',
      query: {
        organizationId,
        configId: API_KEY_CONFIG_ID,
        sortBy: 'createdAt',
        sortDirection: 'desc',
      },
    }),
    'Unable to load the API keys.',
  );
  return listApiKeysResponseSchema.parse(data).apiKeys;
}

/** Hands the new key, secret included, to the caller; the panel keeps it in component state only. */
export async function createApiKey(organizationId: string, name: string): Promise<CreatedApiKey> {
  const data = await unwrap(
    authClient.$fetch<unknown>('/api-key/create', {
      method: 'POST',
      body: { configId: API_KEY_CONFIG_ID, organizationId, name },
    }),
    'Unable to create the API key.',
  );
  return createdApiKeySchema.parse(data);
}

export function revokeApiKey(keyId: string) {
  return unwrap(
    authClient.$fetch<unknown>('/api-key/delete', {
      method: 'POST',
      body: { keyId, configId: API_KEY_CONFIG_ID },
    }),
    'Unable to revoke the API key.',
  );
}
