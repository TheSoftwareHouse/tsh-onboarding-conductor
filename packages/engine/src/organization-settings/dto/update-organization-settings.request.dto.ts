import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { LOCAL_RECORD_ENUM } from '../../openapi/api-enums';
import { LOCAL_RECORD_VALUES, type LocalRecord } from '../domain/local-record';

/** `PATCH /v1/admin/organization/settings`. */
export class UpdateOrganizationSettingsRequestDto {
  @ApiProperty({
    ...LOCAL_RECORD_ENUM,
    description:
      "The organization's new default for what a send-customer-data step keeps. Required.",
    example: 'essentials',
  })
  @IsIn(LOCAL_RECORD_VALUES)
  localRecord!: LocalRecord;
}
