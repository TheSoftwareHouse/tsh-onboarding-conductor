import { ApiProperty } from '@nestjs/swagger';
import { PaginatedMetaResponseDto } from '../../pagination';
import { UndeliveredNotificationResponseDto } from './undelivered-notification.response.dto';

/** One page of undelivered notifications, newest last attempt first. */
export class ListUndeliveredNotificationsResponseDto {
  @ApiProperty({ type: () => UndeliveredNotificationResponseDto, isArray: true })
  items!: UndeliveredNotificationResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}
