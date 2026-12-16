import { ApiProperty } from '@nestjs/swagger';
import type { DocumentExpiry } from '@tsh/ddl-schema';

/** When the customer's identity document stops being valid, as the last verification reported it. */
export class DocumentExpiryDto {
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description:
      'The expiry calendar date (`YYYY-MM-DD`). `null` when the document has no expiry date (`termless`).',
    example: '2030-05-01',
  })
  expiresAt!: string | null;

  @ApiProperty({
    description: '`true` when the document never expires, so `expiresAt` is `null`.',
  })
  termless!: boolean;
}

export function toDocumentExpiryDto(expiry: DocumentExpiry): DocumentExpiryDto {
  return 'expiresAt' in expiry
    ? { expiresAt: expiry.expiresAt, termless: false }
    : { expiresAt: null, termless: true };
}
