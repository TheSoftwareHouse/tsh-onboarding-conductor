import { ApiPropertyOptional } from '@nestjs/swagger';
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
}
