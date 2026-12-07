import { ApiProperty } from '@nestjs/swagger';
import type { WorkflowStatus } from '@tsh/ddl-schema';
import { WORKFLOW_STATUS_ENUM } from '../../openapi/api-enums';
import type { CustomerOnboardingRow } from '../customers.repository';

/** One onboarding run of a customer. */
export class CustomerOnboardingResponseDto {
  @ApiProperty({ format: 'uuid', description: "The onboarding's id." })
  id!: string;

  @ApiProperty({ description: 'The key of the workflow the onboarding ran.', example: 'kyc' })
  workflowKey!: string;

  @ApiProperty({ description: 'The version of that workflow the onboarding ran.', example: 1 })
  workflowVersion!: number;

  @ApiProperty({
    ...WORKFLOW_STATUS_ENUM,
    description: 'Where the onboarding stands: its outcome.',
  })
  status!: WorkflowStatus;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the onboarding started.' })
  createdAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the onboarding finished. `null` while it is open.',
  })
  completedAt!: string | null;
}

/** Every onboarding of a customer, newest first. */
export class ListCustomerOnboardingsResponseDto {
  @ApiProperty({ type: () => CustomerOnboardingResponseDto, isArray: true })
  items!: CustomerOnboardingResponseDto[];
}

export function toCustomerOnboardingResponse(
  row: CustomerOnboardingRow,
): CustomerOnboardingResponseDto {
  return {
    id: row.id,
    workflowKey: row.workflowKey,
    workflowVersion: row.workflowVersion,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt === null ? null : row.completedAt.toISOString(),
  };
}
