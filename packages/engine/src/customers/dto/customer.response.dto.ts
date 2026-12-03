import { ApiProperty } from '@nestjs/swagger';
import { PaginatedMetaResponseDto } from '../../pagination';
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

/** One page of customers, newest first. Mirrors the envelope every other paginated admin list uses. */
export class ListCustomersResponseDto {
  @ApiProperty({ type: () => CustomerResponseDto, isArray: true })
  items!: CustomerResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}

export function toCustomerResponse(customer: CustomerEntity): CustomerResponseDto {
  return {
    id: customer.id,
    externalId: customer.externalId,
    createdAt: customer.createdAt.toISOString(),
  };
}
