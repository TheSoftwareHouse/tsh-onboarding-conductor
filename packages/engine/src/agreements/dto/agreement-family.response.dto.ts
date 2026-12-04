import { ApiProperty } from '@nestjs/swagger';
import { AGREEMENT_TYPE_ENUM } from '../../openapi/api-enums';
import { PaginatedMetaResponseDto } from '../../pagination';
import { type AgreementType } from '../agreement.types';
import type { AgreementFamilyListing } from '../agreements.service';

/** One agreement family with its computed counts. */
export class AgreementFamilyResponseDto {
  @ApiProperty({ maxLength: 100, description: 'The family key.', example: 'eu-b2c-terms' })
  key!: string;

  @ApiProperty({ ...AGREEMENT_TYPE_ENUM })
  type!: AgreementType;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'The highest published version, or `null` when none is published.',
  })
  currentVersion!: number | null;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Published versions of the family.' })
  versionCount!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description: 'Workflows with a non-retired revision, drafts included, that declares the key.',
  })
  usedByCount!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the latest version was published, or `null` when none is.',
  })
  lastPublishedAt!: string | null;
}

/** One page of agreement families. */
export class ListAgreementFamiliesResponseDto {
  @ApiProperty({ type: () => AgreementFamilyResponseDto, isArray: true })
  items!: AgreementFamilyResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}

export function toAgreementFamilyResponse(
  family: AgreementFamilyListing,
): AgreementFamilyResponseDto {
  return {
    key: family.key,
    type: family.type,
    currentVersion: family.currentVersion,
    versionCount: family.versionCount,
    usedByCount: family.usedByCount,
    lastPublishedAt: family.lastPublishedAt?.toISOString() ?? null,
  };
}
