import { ApiProperty } from '@nestjs/swagger';

/** What an admin may read about the signing secret without revealing it. */
export class SigningSecretResponseDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the secret was first created.',
    example: '2026-12-18T10:00:00.000Z',
  })
  createdAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the secret was last rotated; `null` if it never was.',
    example: null,
  })
  rotatedAt!: Date | null;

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
