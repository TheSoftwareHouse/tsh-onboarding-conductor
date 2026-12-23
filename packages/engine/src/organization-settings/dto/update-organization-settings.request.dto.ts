import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, ValidateIf } from 'class-validator';
import { LOCAL_RECORD_ENUM } from '../../openapi/api-enums';
import { LOCAL_RECORD_VALUES, type LocalRecord } from '../domain/local-record';

/** `PATCH /v1/admin/organization/settings`. At least one setting is required. */
export class UpdateOrganizationSettingsRequestDto {
  @ApiPropertyOptional({
    ...LOCAL_RECORD_ENUM,
    description:
      "The organization's new default for what a send-customer-data step keeps. Required when " +
      '`generalNotificationUrl` is absent.',
    example: 'essentials',
  })
  @ValidateIf(
    (dto: UpdateOrganizationSettingsRequestDto) =>
      dto.localRecord !== undefined || dto.generalNotificationUrl === undefined,
  )
  @IsIn(LOCAL_RECORD_VALUES)
  localRecord?: LocalRecord;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Where events no workflow triggered are sent: an absolute `http` or `https` URL with no ' +
      'username, password or fragment, and `https` only in production. `null` clears the ' +
      'address. Required when `localRecord` is absent.',
    example: 'https://client.example.com/notifications',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  generalNotificationUrl?: string | null;
}
