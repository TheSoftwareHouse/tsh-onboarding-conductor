import { ApiProperty } from '@nestjs/swagger';
import type { CustomerEntity } from '../entity/customer.entity';

/** One customer, as every customer endpoint reports it. */
export class CustomerResponseDto {
  @ApiProperty({ format: 'uuid', description: "The customer's own id." })
  id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: 255,
    description:
      "The consumer's own identifier for this customer, unique within the organization. " +
      '`null` when the customer has none.',
    example: 'crm-4711',
  })
  externalId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export function toCustomerResponse(customer: CustomerEntity): CustomerResponseDto {
  return {
    id: customer.id,
    externalId: customer.externalId,
    createdAt: customer.createdAt.toISOString(),
  };
}
