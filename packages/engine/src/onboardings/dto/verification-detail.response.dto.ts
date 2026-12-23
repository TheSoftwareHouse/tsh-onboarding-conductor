import { ApiProperty } from '@nestjs/swagger';

/**
 * The provider's verification detail of one person, read from the provider on this request and
 * kept nowhere by the engine. `applicant`, `images` and `screeningHits` are in the provider's own
 * form: their fields are the provider's, documented by the provider, and `connectorId` says which
 * provider answered.
 */
export class VerificationDetailResponseDto {
  @ApiProperty({
    description: 'The connector whose provider answered; it names the form of the rest.',
    example: 'sumsub_kyc',
  })
  connectorId!: string;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the provider was read.' })
  readAt!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      "The provider's record of the person — identity fields and documents — exactly as it holds " +
      "it. For `sumsub_kyc`, Sumsub's applicant from `GET /resources/applicants/{applicantId}/one`.",
  })
  applicant!: Record<string, unknown>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    isArray: true,
    description:
      "The provider's description of each current image of a document or of the person's face, " +
      'exactly as it holds it; the image route serves each by its id. For `sumsub_kyc`, the items ' +
      "of Sumsub's applicant resources that are not deactivated, and `id` is the `imageId`.",
  })
  images!: Record<string, unknown>[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    isArray: true,
    description:
      "The provider's screening hits exactly as it holds them. For `sumsub_kyc`, the `hits` of " +
      "Sumsub's AML case; none when there is no case.",
  })
  screeningHits!: Record<string, unknown>[];
}
