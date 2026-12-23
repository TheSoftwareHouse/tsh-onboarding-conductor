import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';

/** The engine path this module reads and writes, beside the only code that requests it. */
export const ORGANIZATION_SETTINGS_ENDPOINT = '/v1/admin/organization/settings';

/**
 * What the engine keeps of a customer once it has sent their data on — `LocalRecord` in
 * `engine.openapi.json`. A closed set the engine defines and this panel only renders.
 */
export const LOCAL_RECORD_VALUES = ['full', 'essentials'] as const;

export type LocalRecord = (typeof LOCAL_RECORD_VALUES)[number];

export interface OrganizationSettings {
  localRecord: LocalRecord;
  /** Where events no workflow triggered are sent; `null` when none is set. */
  generalNotificationUrl: string | null;
}

/** What a PATCH may carry: any subset of the settings, with `null` clearing the address. */
export type OrganizationSettingsUpdate = Partial<OrganizationSettings>;

/** The engine's 400 code for a general notification address that is not a valid URL. */
const INVALID_NOTIFICATION_ADDRESS_CODE = 'INVALID_NOTIFICATION_ADDRESS';

const organizationSettingsSchema = z.object({
  localRecord: z.enum(LOCAL_RECORD_VALUES),
  generalNotificationUrl: z.string().nullable(),
});

/** Names the data in `describeRequestFailure`'s role message, so a 403 points at this section. */
const RESOURCE_LABEL = 'organization settings';

const MALFORMED_MESSAGE = 'Response contains malformed organization settings.';

function parseSettings(payload: unknown): OrganizationSettings {
  const parsedPayload = organizationSettingsSchema.safeParse(payload);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return parsedPayload.data;
}

/** Reads the organization's settings in one GET. */
export async function fetchOrganizationSettings(): Promise<OrganizationSettings> {
  try {
    const response = await httpClient.get<unknown>(ORGANIZATION_SETTINGS_ENDPOINT);
    return parseSettings(response.data);
  } catch (cause) {
    throw toApiError(cause, RESOURCE_LABEL);
  }
}

function describeUpdateCode(code: string): string | undefined {
  return code === INVALID_NOTIFICATION_ADDRESS_CODE
    ? 'The notification address is not a valid URL.'
    : undefined;
}

/** Changes the settings named in `input` and leaves the rest. Answers with the same shape as the GET. */
export async function updateOrganizationSettings(
  input: OrganizationSettingsUpdate,
): Promise<OrganizationSettings> {
  const response = await httpClient
    .patch<unknown>(ORGANIZATION_SETTINGS_ENDPOINT, input)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL, describeUpdateCode);
    });
  return parseSettings(response.data);
}
