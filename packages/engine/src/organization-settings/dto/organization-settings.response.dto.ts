import { ApiProperty } from '@nestjs/swagger';
import { LOCAL_RECORD_ENUM } from '../../openapi/api-enums';
import type { LocalRecord } from '../domain/local-record';

/** The organization's settings, as `GET` and `PATCH /v1/admin/organization/settings` answer. */
export class OrganizationSettingsResponseDto {
  @ApiProperty({
    ...LOCAL_RECORD_ENUM,
    description:
      'What a send-customer-data step keeps once it has sent: `full` keeps the full record, ' +
      '`essentials` only the essentials. A step with no explicit choice follows this value.',
    example: 'full',
  })
  localRecord!: LocalRecord;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Where events no workflow triggered are sent; `null` while no address is set.',
    example: 'https://client.example.com/notifications',
  })
  generalNotificationUrl!: string | null;
}
