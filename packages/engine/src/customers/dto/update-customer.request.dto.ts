import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

/**
 * `PATCH /v1/admin/customers/:id`. The key is required: `null` clears the external ID, a string
 * sets it, and a body without the key is a mistake rather than a no-op.
 */
export class UpdateCustomerRequestDto {
  @ApiProperty({
    type: String,
    nullable: true,
    minLength: 1,
    maxLength: 255,
    description:
      "The customer's new external ID, unique within the organization, or `null` to clear it. " +
      'An empty string is refused.',
    example: 'crm-4711',
  })
  @ValidateIf((dto: UpdateCustomerRequestDto) => dto.externalId !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  externalId!: string | null;
}
