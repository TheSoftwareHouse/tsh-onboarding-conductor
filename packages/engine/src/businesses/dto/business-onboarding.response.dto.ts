import { ApiProperty } from '@nestjs/swagger';
import type { WorkflowStatus } from '@tsh/ddl-schema';
import { WORKFLOW_STATUS_ENUM } from '../../openapi/api-enums';
import type { BusinessOnboardingRow } from '../businesses.repository';

/** One onboarding run of a business. */
export class BusinessOnboardingResponseDto {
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

/** Every onboarding of a business, newest first. */
export class ListBusinessOnboardingsResponseDto {
  @ApiProperty({ type: () => BusinessOnboardingResponseDto, isArray: true })
  items!: BusinessOnboardingResponseDto[];
}

export function toBusinessOnboardingResponse(
  row: BusinessOnboardingRow,
): BusinessOnboardingResponseDto {
  return {
    id: row.id,
    workflowKey: row.workflowKey,
    workflowVersion: row.workflowVersion,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt === null ? null : row.completedAt.toISOString(),
  };
}
