import { ApiProperty } from '@nestjs/swagger';
import { PaginatedMetaResponseDto } from '../../pagination';
import type { AgreementReference } from '../../workflows/workflow-registry.service';

/** One revision of a workflow that declares the agreement. */
export class AgreementWorkflowRevisionResponseDto {
  @ApiProperty({ type: 'integer', minimum: 1, description: 'The revision number.' })
  version!: number;

  @ApiProperty({ enum: ['draft', 'published'], description: 'Retired revisions are not listed.' })
  status!: 'draft' | 'published';

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The step that collects the acceptance, or `null` when the declaration names none.',
  })
  step!: string | null;
}

/** One workflow whose non-retired revisions declare the agreement. */
export class AgreementWorkflowResponseDto {
  @ApiProperty({ description: 'The workflow id.', example: 'eu-b2c-individual-kyc-eea' })
  workflowId!: string;

  @ApiProperty({ type: String, nullable: true, description: 'The workflow name, when it has one.' })
  name!: string | null;

  @ApiProperty({
    type: () => AgreementWorkflowRevisionResponseDto,
    isArray: true,
    description: 'The revisions declaring the agreement, oldest first.',
  })
  revisions!: AgreementWorkflowRevisionResponseDto[];
}

/** One page of workflows referencing an agreement. */
export class ListAgreementWorkflowsResponseDto {
  @ApiProperty({ type: () => AgreementWorkflowResponseDto, isArray: true })
  items!: AgreementWorkflowResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}

export function toAgreementWorkflowResponse(
  reference: AgreementReference,
): AgreementWorkflowResponseDto {
  return {
    workflowId: reference.workflowId,
    name: reference.name,
    revisions: reference.revisions.map(({ version, status, step }) => ({ version, status, step })),
  };
}
