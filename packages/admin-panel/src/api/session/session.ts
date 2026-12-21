import { z } from 'zod';
import { ORGANIZATION_ROLES } from '@/api/organization/organization';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';

/** The engine path this module reads, beside the only code that requests it. */
export const ADMIN_SESSION_ENDPOINT = '/v1/admin/session';

/**
 * Mirrors the engine's `ADMIN_PERMISSION_STATEMENTS`, as `resource:action`, except `apiKey`: the
 * engine declares it there for the organization plugin, but only better-auth's own endpoints check
 * it, so the panel lists it with the organization statements below.
 */
export const ENGINE_PERMISSIONS = [
  'onboarding:read',
  'onboarding:review',
  'onboarding:export',
  'workflow:read',
  'workflow:write',
  'workflow:publish',
  'connector:read',
  'connector:write',
  'encryption:read',
  'encryption:write',
  'audit:read',
  'agreement:read',
  'agreement:write',
  'customer:read',
  'customer:write',
  'settings:read',
  'settings:write',
  'business:read',
  'signingSecret:read',
  'signingSecret:write',
  'notification:read',
  'notification:resend',
] as const;

/** The better-auth organization statements the engine lists beside its own. */
export const ORGANIZATION_PERMISSIONS = [
  'organization:update',
  'member:create',
  'member:update',
  'member:delete',
  'invitation:create',
  'invitation:cancel',
  'apiKey:create',
  'apiKey:read',
  'apiKey:update',
  'apiKey:delete',
] as const;

export type EnginePermission = (typeof ENGINE_PERMISSIONS)[number];
export type OrganizationPermission = (typeof ORGANIZATION_PERMISSIONS)[number];

const adminSessionSchema = z.object({
  userId: z.string().nullable(),
  email: z.string().nullable(),
  platformRole: z.string().nullable(),
  organizationId: z.string().nullable(),
  organizationRole: z.enum(ORGANIZATION_ROLES).nullable(),
  permissions: z.array(z.string()),
  /** The operator must replace a password they did not choose before anything else (ADR 0076). */
  passwordChangeRequired: z.boolean(),
});

/** The signed-in operator's identity and what their active organization's role may do. */
export type AdminSession = z.infer<typeof adminSessionSchema>;

/** Reads the signed-in operator's own permissions; the engine takes no user id. */
export async function fetchAdminSession(): Promise<AdminSession> {
  let response;
  try {
    response = await httpClient.get<unknown>(ADMIN_SESSION_ENDPOINT);
  } catch (cause) {
    throw toApiError(cause, 'session');
  }

  const parsedPayload = adminSessionSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError('Response contains a malformed session.');
  }

  return parsedPayload.data;
}
