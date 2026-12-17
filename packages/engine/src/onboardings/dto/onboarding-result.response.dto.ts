import { ApiProperty } from '@nestjs/swagger';
import { KYC_OUTCOMES, type ConnectorRejectionReason, type WorkflowStatus } from '@tsh/ddl-schema';
import { CONNECTOR_REJECTION_REASON_ENUM, WORKFLOW_STATUS_ENUM } from '../../openapi/api-enums';
import { OnboardingTransitionResponseDto } from './list-onboarding-transitions.response.dto';

/** The steps an onboarding went through, as the admin transitions read reports them. */
export class OnboardingResultStepsResponseDto {
  @ApiProperty({ type: () => OnboardingTransitionResponseDto, isArray: true })
  items!: OnboardingTransitionResponseDto[];

  @ApiProperty({
    description:
      'True when the onboarding moved more times than the read covers, so the chain starts in ' +
      'the middle rather than at the beginning.',
  })
  truncated!: boolean;
}

/** One submitted field of the onboarding. */
export class OnboardingResultFieldResponseDto {
  @ApiProperty({ description: 'The field key the workflow collects it under.', example: 'email' })
  key!: string;

  @ApiProperty({ description: 'The key as a readable label.', example: 'Email' })
  label!: string;

  @ApiProperty({
    nullable: true,
    description:
      'The submitted value, as stored. Any JSON value: a string, a number, a boolean, an object, ' +
      'an array or `null`.',
    example: 'jane@example.com',
  })
  value!: unknown;
}

/** The data the onboarding collected. */
export class OnboardingResultDataResponseDto {
  @ApiProperty({
    type: () => OnboardingResultFieldResponseDto,
    isArray: true,
    description: 'The fields the workflow declares and keeps, in step order, that were submitted.',
  })
  fields!: OnboardingResultFieldResponseDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      'Submitted keys the workflow definition does not declare. All the submitted data when the ' +
      'definition is no longer available. `null` when there are none.',
  })
  otherData!: Record<string, unknown> | null;
}

/** One document of the onboarding that can be fetched. */
export class OnboardingResultDocumentResponseDto {
  @ApiProperty({ format: 'uuid', description: 'The id to fetch the document by.' })
  documentId!: string;

  @ApiProperty({ description: 'The step whose upload field the document belongs to.' })
  stepName!: string;

  @ApiProperty({ description: 'The upload field the document was sent for.' })
  fieldName!: string;

  @ApiProperty({ description: 'The verified content type of the document.', example: 'image/png' })
  contentType!: string;

  @ApiProperty({ type: 'integer', description: 'The verified size of the document in bytes.' })
  sizeBytes!: number;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the upload completed.' })
  completedAt!: string;
}

/** The provider's verdict on the onboarding. */
export class OnboardingResultVerdictResponseDto {
  @ApiProperty({
    enum: [...KYC_OUTCOMES],
    description: 'The provider-neutral outcome of the check.',
  })
  outcome!: (typeof KYC_OUTCOMES)[number];

  @ApiProperty({
    type: [String],
    description:
      'Machine-readable reason codes the provider gave. Only `refused` and `retry` carry them; ' +
      'empty for any other outcome, or when the provider gave none.',
  })
  reasonCodes!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "The provider's message meant for the customer, when it gave one. Only `refused` and " +
      '`retry` carry it.',
  })
  customerMessage!: string | null;
}

/**
 * Everything the engine can say about one onboarding to its organization's back end. After the
 * local record was dropped it holds the essentials only, and says so in `localRecordDropped`.
 */
export class OnboardingResultResponseDto {
  @ApiProperty({ format: 'uuid', description: "The onboarding's id." })
  onboardingId!: string;

  @ApiProperty({ description: 'The key of the workflow the onboarding runs.', example: 'kyc' })
  workflowId!: string;

  @ApiProperty({ type: 'integer', description: 'The version of that workflow it runs.' })
  workflowVersion!: number;

  @ApiProperty(WORKFLOW_STATUS_ENUM)
  status!: WorkflowStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The step the onboarding stands on. `null` once it is terminal.',
  })
  currentStep!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the onboarding finished. `null` while it is live.',
  })
  completedAt!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  customerId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  businessId!: string | null;

  @ApiProperty({
    ...CONNECTOR_REJECTION_REASON_ENUM,
    nullable: true,
    description: 'Why the onboarding was rejected. `null` when it was not.',
  })
  rejectionReason!: ConnectorRejectionReason | null;

  @ApiProperty({
    description:
      'True when the engine dropped its local record after sending it on. `data`, `verdict` and ' +
      '`documents` are then empty: only the essentials are answered.',
  })
  localRecordDropped!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  localRecordDroppedAt!: string | null;

  @ApiProperty({ type: () => OnboardingResultStepsResponseDto })
  steps!: OnboardingResultStepsResponseDto;

  @ApiProperty({
    type: () => OnboardingResultDataResponseDto,
    nullable: true,
    description: 'The submitted data. `null` after the local record was dropped.',
  })
  data!: OnboardingResultDataResponseDto | null;

  @ApiProperty({
    type: () => OnboardingResultDocumentResponseDto,
    isArray: true,
    description:
      'The documents that can be fetched, oldest first. Empty after the local record was dropped.',
  })
  documents!: OnboardingResultDocumentResponseDto[];

  @ApiProperty({
    type: () => OnboardingResultVerdictResponseDto,
    nullable: true,
    description:
      "The provider's verdict. `null` when no check reported one, and after the local record was dropped.",
  })
  verdict!: OnboardingResultVerdictResponseDto | null;
}
