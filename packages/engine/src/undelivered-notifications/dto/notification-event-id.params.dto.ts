import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** The path of one notification: a malformed ID is a validation error, not a query the database rejects. */
export class NotificationEventIdParamsDto {
  @ApiProperty({
    format: 'uuid',
    description: "The notification's event ID, the `webhook-id` its delivery carries.",
  })
  @IsUUID()
  eventId!: string;
}
