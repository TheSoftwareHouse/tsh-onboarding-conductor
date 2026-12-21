import { ApiProperty } from '@nestjs/swagger';

/** The signing secret's value, as `POST /v1/admin/organization/signing-secret/reveal` answers. */
export class RevealedSigningSecretResponseDto {
  @ApiProperty({
    description:
      'The secret that signs outbound notifications. Pass it to the Standard Webhooks library ' +
      'as given, including the `whsec_` prefix.',
    example: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  })
  secret!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the previous secret stops signing, while a rotation window is open; otherwise `null`.',
    example: null,
  })
  previousExpiresAt!: Date | null;
}
