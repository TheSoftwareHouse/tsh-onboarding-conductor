import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AGREEMENT_TYPE_ENUM } from '../../openapi/api-enums';
import { PaginationQueryDto } from '../../pagination';
import { AGREEMENT_TYPES, type AgreementType } from '../agreement.types';
import { AGREEMENT_KEY_PATTERN } from './publish-agreement.request.dto';

/** What `GET /v1/admin/agreements` narrows on, on top of the inherited `page`/`limit` window. */
export class ListAgreementFamiliesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Case-insensitive substring match against the agreement key.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ ...AGREEMENT_TYPE_ENUM, description: 'Only families of this type.' })
  @IsOptional()
  @IsIn(AGREEMENT_TYPES)
  type?: AgreementType;
}

/** The path of one agreement family. */
export class AgreementFamilyParamsDto {
  @ApiProperty({
    maxLength: 100,
    pattern: AGREEMENT_KEY_PATTERN.source,
    description: 'The agreement family key.',
    example: 'eu-b2c-terms',
  })
  @IsString()
  @MaxLength(100)
  @Matches(AGREEMENT_KEY_PATTERN)
  key!: string;
}
