import { ApiProperty } from '@nestjs/swagger';
import { AGREEMENT_TYPE_ENUM } from '../../openapi/api-enums';
import { PaginatedMetaResponseDto } from '../../pagination';
import { type AgreementType } from '../agreement.types';
import type { AgreementVersionEntity } from '../entity/agreement-version.entity';
import type { PublishedAgreement } from '../agreements.service';

/** One published version, as every agreement endpoint reports it. */
export class AgreementResponseDto {
  @ApiProperty({
    format: 'uuid',
    description: "The version's own id: what a link, and the accept route, name.",
  })
  id!: string;

  @ApiProperty({
    maxLength: 100,
    description: 'The family this is a version of.',
    example: 'eu-b2c-terms',
  })
  key!: string;

  @ApiProperty({ ...AGREEMENT_TYPE_ENUM })
  type!: AgreementType;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
    description: 'Monotonic within the family, from 1. The engine derives it; nobody submits it.',
  })
  version!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  publishedAt!: string;
}

/**
 * What a publish reports back. `linkedOnboardings` counts only the links this publish actually
 * created — an onboarding already holding the new version is not counted and was not notified.
 */
export class PublishAgreementResponseDto extends AgreementResponseDto {
  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      'Onboardings this publish linked the new version to as pending, each of which was ' +
      'notified. One already holding the version is neither counted nor notified.',
  })
  linkedOnboardings!: number;
}

/** One published version of a family, with whether it is the family's current one. */
export class AgreementVersionResponseDto extends AgreementResponseDto {
  @ApiProperty({ description: "Whether this is the family's current (highest) version." })
  current!: boolean;
}

/** One page of a family's versions. */
export class ListAgreementVersionsResponseDto {
  @ApiProperty({ type: () => AgreementVersionResponseDto, isArray: true })
  items!: AgreementVersionResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}

/**
 * Maps a version and its family, joined, onto the one shape the API reports. The entity carries
 * `publishedAt` as a `Date`; this is the one place it becomes ISO text.
 */
export function toAgreementResponse(agreement: AgreementVersionEntity): AgreementResponseDto {
  return {
    id: agreement.agreementVersionId,
    key: agreement.agreement.key,
    type: agreement.agreement.type,
    version: agreement.version,
    publishedAt: agreement.publishedAt.toISOString(),
  };
}

export function toPublishAgreementResponse(
  published: PublishedAgreement,
): PublishAgreementResponseDto {
  return {
    ...toAgreementResponse(published.agreement),
    linkedOnboardings: published.linkedOnboardings,
  };
}

export function toAgreementVersionResponse(
  agreement: AgreementVersionEntity,
  current: boolean,
): AgreementVersionResponseDto {
  return { ...toAgreementResponse(agreement), current };
}
