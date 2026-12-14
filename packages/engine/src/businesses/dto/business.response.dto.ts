import { ApiProperty } from '@nestjs/swagger';
import type { BusinessEntity } from '../entity/business.entity';

/** One business, as every business endpoint reports it. */
export class BusinessResponseDto {
  @ApiProperty({ format: 'uuid', description: "The business's own id." })
  id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: 255,
    description:
      "The consumer's own identifier for this business, unique within the organization. " +
      '`null` when the business has none.',
    example: 'crm-4711',
  })
  externalId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export function toBusinessResponse(business: BusinessEntity): BusinessResponseDto {
  return {
    id: business.id,
    externalId: business.externalId,
    createdAt: business.createdAt.toISOString(),
  };
}
