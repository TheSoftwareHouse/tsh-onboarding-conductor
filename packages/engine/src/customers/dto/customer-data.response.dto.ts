import { ApiProperty } from '@nestjs/swagger';

/** One collected field of an onboarding. */
export class CustomerDataFieldResponseDto {
  @ApiProperty({ description: 'The field key the workflow collects it under.', example: 'email' })
  key!: string;

  @ApiProperty({ description: 'The key as a readable label.', example: 'Email' })
  label!: string;

  @ApiProperty({
    nullable: true,
    description:
      'The collected value, as stored. Any JSON value: a string, a number, a boolean, an object, ' +
      'an array or `null`.',
    example: 'jane@example.com',
  })
  value!: unknown;
}

/** What one onboarding collected about the customer. */
export class CustomerOnboardingDataResponseDto {
  @ApiProperty({ format: 'uuid', description: "The onboarding's id." })
  onboardingId!: string;

  @ApiProperty({ description: 'The key of the workflow the onboarding ran.', example: 'kyc' })
  workflowKey!: string;

  @ApiProperty({ description: 'The version of that workflow the onboarding ran.', example: 1 })
  workflowVersion!: number;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the onboarding started.' })
  createdAt!: string;

  @ApiProperty({
    type: () => CustomerDataFieldResponseDto,
    isArray: true,
    description:
      'The fields the workflow declares and keeps, in step order, that the onboarding collected.',
  })
  fields!: CustomerDataFieldResponseDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      'Collected keys the workflow definition does not declare. The whole collected data when the ' +
      'definition is no longer available. `null` when there are none.',
  })
  otherData!: Record<string, unknown> | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the collected data and documents were dropped after being sent on. `null` when they ' +
      'are kept.',
  })
  localRecordDroppedAt!: string | null;
}

/** The fields the Conductor keeps on the customer itself. */
export class CustomerKeptDataResponseDto {
  @ApiProperty({
    type: () => CustomerDataFieldResponseDto,
    isArray: true,
    description: 'The kept fields, in the order they are stored.',
  })
  fields!: CustomerDataFieldResponseDto[];

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the kept data was last written.',
  })
  updatedAt!: string;
}

/** The data collected about a customer, per onboarding, newest first. */
export class CustomerDataResponseDto {
  @ApiProperty({ format: 'uuid', description: 'The customer id.' })
  customerId!: string;

  @ApiProperty({
    type: () => CustomerKeptDataResponseDto,
    nullable: true,
    description:
      'The data the Conductor keeps on the customer, which outlives the onboardings. `null` ' +
      'when nothing is kept.',
  })
  keptData!: CustomerKeptDataResponseDto | null;

  @ApiProperty({ type: () => CustomerOnboardingDataResponseDto, isArray: true })
  onboardings!: CustomerOnboardingDataResponseDto[];
}
