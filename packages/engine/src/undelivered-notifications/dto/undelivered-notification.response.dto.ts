import { ApiProperty } from '@nestjs/swagger';
import type { WebhookOutboxEntity } from '../../webhook/entity/webhook-outbox.entity';
import {
  isBusinessEventPayload,
  WEBHOOK_EVENT_TYPES,
  WebhookEventType,
} from '../../webhook/webhook-event';

export const NOTIFICATION_RECORD_TYPE_ONBOARDING = 'onboarding';
export const NOTIFICATION_RECORD_TYPE_BUSINESS = 'business';

const NOTIFICATION_RECORD_TYPES = [
  NOTIFICATION_RECORD_TYPE_ONBOARDING,
  NOTIFICATION_RECORD_TYPE_BUSINESS,
] as const;

export const UNDELIVERED_REASON_DELIVERY_FAILED = 'delivery_failed';
export const UNDELIVERED_REASON_NO_ADDRESS = 'no_address';

const UNDELIVERED_REASONS = [
  UNDELIVERED_REASON_DELIVERY_FAILED,
  UNDELIVERED_REASON_NO_ADDRESS,
] as const;

/** What a notification concerns, taken from its event. A union later events extend. */
export class NotificationRecordResponseDto {
  @ApiProperty({
    enum: NOTIFICATION_RECORD_TYPES,
    description: 'The kind of record the notification is about.',
  })
  type!: (typeof NOTIFICATION_RECORD_TYPES)[number];

  @ApiProperty({ format: 'uuid', description: "The record's id." })
  id!: string;
}

/** One notification the Conductor gave up delivering. */
export class UndeliveredNotificationResponseDto {
  @ApiProperty({
    format: 'uuid',
    description: "The notification's event ID, the `webhook-id` of every delivery attempt.",
  })
  eventId!: string;

  @ApiProperty({ enum: WEBHOOK_EVENT_TYPES, description: 'The type of the event.' })
  type!: WebhookEventType;

  @ApiProperty({ type: () => NotificationRecordResponseDto })
  record!: NotificationRecordResponseDto;

  @ApiProperty({
    enum: UNDELIVERED_REASONS,
    description:
      '`delivery_failed`: every delivery attempt failed. `no_address`: nothing was sent because the organization had no general notification address.',
  })
  reason!: (typeof UNDELIVERED_REASONS)[number];

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the latest delivery attempt started; `null` if none was recorded, as for a notification that was never sent.',
    example: '2026-12-21T10:00:00.000Z',
  })
  lastAttemptedAt!: string | null;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Delivery attempts made so far.' })
  attempts!: number;
}

export function toUndeliveredNotificationResponse(
  entry: WebhookOutboxEntity,
): UndeliveredNotificationResponseDto {
  return {
    eventId: entry.eventId,
    type: entry.eventType,
    record: isBusinessEventPayload(entry.payload)
      ? { type: NOTIFICATION_RECORD_TYPE_BUSINESS, id: entry.payload.business.id }
      : { type: NOTIFICATION_RECORD_TYPE_ONBOARDING, id: entry.payload.onboarding.id },
    reason:
      entry.endpointUrl === null
        ? UNDELIVERED_REASON_NO_ADDRESS
        : UNDELIVERED_REASON_DELIVERY_FAILED,
    lastAttemptedAt: entry.lastAttemptedAt?.toISOString() ?? null,
    attempts: entry.attempts,
  };
}
