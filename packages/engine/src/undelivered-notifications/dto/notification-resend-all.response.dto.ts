import { ApiProperty } from '@nestjs/swagger';
import { UndeliveredNotificationResponseDto } from './undelivered-notification.response.dto';

/** The outcome of one "resend all": at most the most recent `RESEND_ALL_LIMIT` notifications. */
export class NotificationResendAllResponseDto {
  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      'Notifications a resend was attempted for. One whose claim a concurrent resend won is not counted.',
  })
  attempted!: number;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Attempts the receiver accepted.' })
  delivered!: number;

  @ApiProperty({
    type: () => UndeliveredNotificationResponseDto,
    isArray: true,
    description: 'The notifications that failed again and are still undelivered.',
  })
  stillUndelivered!: UndeliveredNotificationResponseDto[];
}
