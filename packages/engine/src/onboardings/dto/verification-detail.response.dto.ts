import { ApiProperty } from '@nestjs/swagger';

/** Who the provider says the person is. */
export class VerificationIdentityResponseDto {
  @ApiProperty({ type: String, nullable: true, description: 'Given name.', example: 'Jane' })
  firstName!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Middle name.' })
  middleName!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Family name.', example: 'Doe' })
  lastName!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Date of birth as the provider holds it.',
    example: '1990-01-31',
  })
  dateOfBirth!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Place of birth.' })
  placeOfBirth!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Country of residence, ISO 3166-1 alpha-3.',
    example: 'POL',
  })
  country!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Nationality, ISO 3166-1 alpha-3.',
    example: 'POL',
  })
  nationality!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Gender as the provider holds it.' })
  gender!: string | null;
}

/** One identity document the person submitted. */
export class VerificationDocumentResponseDto {
  @ApiProperty({ description: "The provider's document type.", example: 'PASSPORT' })
  type!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Issuing country.', example: 'POL' })
  country!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Document number.' })
  number!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Given name on the document.' })
  firstName!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Family name on the document.' })
  lastName!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Date of birth on the document.' })
  dateOfBirth!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Date the document was issued.' })
  issuedDate!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Date the document is valid until.' })
  validUntil!: string | null;
}

/** One image the provider holds, fetched by its id on the image route. */
export class VerificationImageResponseDto {
  @ApiProperty({ description: 'The id to fetch the image by.', example: '1234567890' })
  imageId!: string;

  @ApiProperty({ type: String, nullable: true, description: 'The document type it belongs to.' })
  documentType!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Which side of the document it shows.',
  })
  documentSide!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Issuing country.' })
  country!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The file name it was sent under.' })
  fileName!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The image's file format as the provider reports it, e.g. `jpeg`.",
  })
  fileType!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'When the provider received it, as the provider reports it.',
  })
  addedAt!: string | null;
}

/**
 * The provider's verification detail of one person, read from the provider on this request and
 * kept nowhere by the engine.
 */
export class VerificationDetailResponseDto {
  @ApiProperty({
    description: 'The connector whose provider answered.',
    example: 'sumsub_kyc',
  })
  connectorId!: string;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the provider was read.' })
  readAt!: string;

  @ApiProperty({ type: () => VerificationIdentityResponseDto })
  identity!: VerificationIdentityResponseDto;

  @ApiProperty({ type: () => VerificationDocumentResponseDto, isArray: true })
  documents!: VerificationDocumentResponseDto[];

  @ApiProperty({ type: () => VerificationImageResponseDto, isArray: true })
  images!: VerificationImageResponseDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    isArray: true,
    description:
      "The provider's screening hits exactly as it holds them. The shape is the provider's, not " +
      "the Conductor's.",
  })
  screeningHits!: Record<string, unknown>[];
}
