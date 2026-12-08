import { ApiProperty } from '@nestjs/swagger';
import type { WorkflowStatus } from '@tsh/ddl-schema';
import { WORKFLOW_STATUS_ENUM } from '../../openapi/api-enums';
import { PaginatedMetaResponseDto } from '../../pagination';
import type { CustomerEntity } from '../entity/customer.entity';
import type { LatestOnboarding } from '../customers.repository';
import { CustomerResponseDto, toCustomerResponse } from './customer.response.dto';

/** The newest onboarding of a customer, whatever its status. */
export class CustomerLatestOnboardingResponseDto {
  @ApiProperty({ format: 'uuid', description: "The onboarding's id." })
  id!: string;

  @ApiProperty({ ...WORKFLOW_STATUS_ENUM })
  status!: WorkflowStatus;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the onboarding started.' })
  createdAt!: string;
}

/** One customer in the list: the customer, and where its latest onboarding stands. */
export class CustomerListItemResponseDto extends CustomerResponseDto {
  @ApiProperty({
    type: () => CustomerLatestOnboardingResponseDto,
    nullable: true,
    description: "The customer's newest onboarding. `null` when the customer has none.",
  })
  latestOnboarding!: CustomerLatestOnboardingResponseDto | null;
}

/** One page of customers, newest first. Mirrors the envelope every other paginated admin list uses. */
export class ListCustomersResponseDto {
  @ApiProperty({ type: () => CustomerListItemResponseDto, isArray: true })
  items!: CustomerListItemResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}

export function toCustomerListItemResponse(
  customer: CustomerEntity,
  latest: LatestOnboarding | undefined,
): CustomerListItemResponseDto {
  return {
    ...toCustomerResponse(customer),
    latestOnboarding: latest
      ? { id: latest.id, status: latest.status, createdAt: latest.createdAt.toISOString() }
      : null,
  };
}
