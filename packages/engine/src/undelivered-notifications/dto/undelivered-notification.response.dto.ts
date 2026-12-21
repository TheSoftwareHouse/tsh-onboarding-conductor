import { ApiProperty } from '@nestjs/swagger';
import type { WebhookOutboxEntity } from '../../webhook/entity/webhook-outbox.entity';
import { WEBHOOK_EVENT_TYPES, WebhookEventType } from '../../webhook/webhook-event';

export const NOTIFICATION_RECORD_TYPE_ONBOARDING = 'onboarding';

/** What a notification concerns. A union later events extend. */
export class NotificationRecordResponseDto {
  @ApiProperty({
    enum: [NOTIFICATION_RECORD_TYPE_ONBOARDING],
    description: 'The kind of record the notification is about.',
  })
  type!: typeof NOTIFICATION_RECORD_TYPE_ONBOARDING;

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
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the latest delivery attempt started; `null` if none was recorded.',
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
    record: { type: NOTIFICATION_RECORD_TYPE_ONBOARDING, id: entry.onboardingId },
    lastAttemptedAt: entry.lastAttemptedAt?.toISOString() ?? null,
    attempts: entry.attempts,
  };
}
