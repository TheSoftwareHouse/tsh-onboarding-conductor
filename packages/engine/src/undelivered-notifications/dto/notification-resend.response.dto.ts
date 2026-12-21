import { ApiProperty } from '@nestjs/swagger';
import type { ResendOutcome } from '../../webhook/delivery/http-delivery.service';

/** The outcome of one resend attempt. A failed attempt is still a successful request. */
export class NotificationResendResponseDto {
  @ApiProperty({ format: 'uuid', description: "The notification's event ID." })
  eventId!: string;

  @ApiProperty({
    description:
      'Whether the receiver accepted the attempt. `false` keeps the notification on the undelivered list.',
  })
  delivered!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When this attempt started.',
    example: '2026-12-21T10:00:00.000Z',
  })
  lastAttemptedAt!: string;
}

export function toNotificationResendResponse({
  delivered,
  entry,
}: ResendOutcome): NotificationResendResponseDto {
  return {
    eventId: entry.eventId,
    delivered,
    lastAttemptedAt: (entry.lastAttemptedAt as Date).toISOString(),
  };
}
