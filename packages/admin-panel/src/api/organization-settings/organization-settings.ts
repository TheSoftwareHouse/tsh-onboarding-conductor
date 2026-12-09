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
}

const organizationSettingsSchema = z.object({
  localRecord: z.enum(LOCAL_RECORD_VALUES),
});

/** Names the data in `describeRequestFailure`'s role message, so a 403 points at this section. */
const RESOURCE_LABEL = 'organization settings';

const MALFORMED_MESSAGE = 'Response contains malformed organization settings.';

function parseSettings(payload: unknown): OrganizationSettings {
  const parsedPayload = organizationSettingsSchema.safeParse(payload);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return { localRecord: parsedPayload.data.localRecord };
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

/** Chooses what the engine keeps once a customer's data is sent on. Answers with the same shape as the GET. */
export async function updateOrganizationSettings(input: {
  localRecord: LocalRecord;
}): Promise<OrganizationSettings> {
  const response = await httpClient
    .patch<unknown>(ORGANIZATION_SETTINGS_ENDPOINT, input)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL);
    });
  return parseSettings(response.data);
}
