import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../pagination';

/**
 * What `GET /v1/admin/customers` narrows on, on top of the inherited `page`/`limit` window. Every
 * customer of the organization is listed by default, newest first.
 */
export class ListCustomersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 255,
    description: 'Only the customer holding this external ID: the page holds it, or nothing.',
    example: 'crm-4711',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  externalId?: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 255,
    description:
      'Matches the customer whose id is exactly this text (when it is a UUID), or customers whose ' +
      'external ID contains it, ignoring case. Combines with `externalId` by AND.',
    example: 'crm-47',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  search?: string;
}
