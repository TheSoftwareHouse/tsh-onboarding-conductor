import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { createPaginatedResponseSchema } from '@/services/api/paginated-response';
import type { PaginationWindow } from '@/lib/pagination';

/**
 * The most notifications one "resend all" attempts, most recent first: the engine's
 * `RESEND_ALL_LIMIT`, declared again here because the panel has no workspace dependency on it.
 */
export const RESEND_ALL_LIMIT = 100;

/** The engine path this module reads and writes, beside the only code that requests it. */
export const UNDELIVERED_NOTIFICATIONS_ENDPOINT = '/v1/admin/notifications/undelivered';

/** Why a notification is undelivered: the endpoint refused it, or no address was set to send it to. */
export const NOTIFICATION_REASONS = ['delivery_failed', 'no_address'] as const;

/** The engine's 409 code for resending a notification when no general notification address is set. */
export const NOTIFICATION_ADDRESS_NOT_SET_CODE = 'NOTIFICATION_ADDRESS_NOT_SET';

/** Names the data in `describeRequestFailure`'s role message, so a 403 points at this page. */
const RESOURCE_LABEL = 'undelivered notifications';

const MALFORMED_MESSAGE = 'Response contains a malformed notification.';

/** What a notification is about: an onboarding, or a business (a customer's company). */
export const RECORD_TYPES = ['onboarding', 'business'] as const;

const undeliveredNotificationSchema = z.object({
  eventId: z.string(),
  // Any non-empty type: an event type the panel does not know yet renders as its raw value.
  type: z.string().min(1),
  record: z.object({ type: z.enum(RECORD_TYPES), id: z.string() }),
  reason: z.enum(NOTIFICATION_REASONS),
  lastAttemptedAt: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
});

const paginatedUndeliveredNotificationsSchema = createPaginatedResponseSchema(
  undeliveredNotificationSchema,
);

const resendResultSchema = z.object({
  eventId: z.string(),
  delivered: z.boolean(),
  lastAttemptedAt: z.string(),
});

const resendAllResultSchema = z.object({
  attempted: z.number().int().nonnegative(),
  delivered: z.number().int().nonnegative(),
  stillUndelivered: z.array(undeliveredNotificationSchema),
});

/** A notification the Conductor gave up delivering: `UndeliveredNotificationResponseDto`. */
export type UndeliveredNotification = z.infer<typeof undeliveredNotificationSchema>;

/** One page of undelivered notifications together with the window the endpoint reported. */
export interface UndeliveredNotificationsPage {
  records: UndeliveredNotification[];
  pagination: PaginationWindow;
}

/** The outcome of one resend attempt: `NotificationResendResponseDto`. */
export type NotificationResendResult = z.infer<typeof resendResultSchema>;

/** The outcome of a resend of everything undelivered: `NotificationResendAllResponseDto`. */
export type NotificationResendAllResult = z.infer<typeof resendAllResultSchema>;

export interface UndeliveredNotificationsQuery {
  page: number;
  limit: number;
}

/** Reads one page of the notifications the Conductor gave up delivering, newest attempt first. */
export async function fetchUndeliveredNotifications(
  query: UndeliveredNotificationsQuery,
): Promise<UndeliveredNotificationsPage> {
  let response;
  try {
    response = await httpClient.get<unknown>(UNDELIVERED_NOTIFICATIONS_ENDPOINT, {
      params: query,
    });
  } catch (cause) {
    throw toApiError(cause, RESOURCE_LABEL);
  }

  const parsedPayload = paginatedUndeliveredNotificationsSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }

  return {
    records: parsedPayload.data.items,
    pagination: parsedPayload.data.meta.pagination,
  };
}

function describeResendCode(code: string): string | undefined {
  return code === NOTIFICATION_ADDRESS_NOT_SET_CODE
    ? 'No general notification address is set.'
    : undefined;
}

/** Makes one signed attempt now; a failed attempt still answers 200 with `delivered: false`. */
export async function resendUndeliveredNotification(
  eventId: string,
): Promise<NotificationResendResult> {
  const response = await httpClient
    .post<unknown>(`${UNDELIVERED_NOTIFICATIONS_ENDPOINT}/${encodeURIComponent(eventId)}/resend`)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL, describeResendCode);
    });
  const parsedPayload = resendResultSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return parsedPayload.data;
}

/** Makes one signed attempt at every notification undelivered now. */
export async function resendAllUndeliveredNotifications(): Promise<NotificationResendAllResult> {
  const response = await httpClient
    .post<unknown>(`${UNDELIVERED_NOTIFICATIONS_ENDPOINT}/resend`)
    .catch((cause: unknown) => {
      throw toApiError(cause, RESOURCE_LABEL);
    });
  const parsedPayload = resendAllResultSchema.safeParse(response.data);
  if (!parsedPayload.success) {
    throw invalidPayloadError(MALFORMED_MESSAGE);
  }
  return parsedPayload.data;
}
