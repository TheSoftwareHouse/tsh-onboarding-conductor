import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, Length } from 'class-validator';

export class CreateOnboardingDto {
  @ApiProperty({
    description:
      'Id of a published workflow. The onboarding starts on its latest published revision and ' +
      'stays pinned to that revision for its whole life.',
    example: 'eu-b2c-individual-kyc-eea',
  })
  @IsString()
  @IsNotEmpty()
  workflowId!: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 255,
    description:
      "The consumer's own reference for the customer the onboarding creates. Accepted only by a " +
      "workflow that has a create-customer step, and unique among the organization's customers. " +
      'Refused beside a `customerId`: a linked customer keeps its own external id.',
    example: 'crm-1',
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  customerExternalId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Id of an existing customer of the organization, to link the onboarding to. Accepted by a ' +
      'workflow that accepts either a new or an existing customer, and required by one that ' +
      'requires an existing customer; refused by any other. An unknown id answers 404.',
  })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 255,
    description:
      "The consumer's own reference for the business the onboarding creates. Accepted only by a " +
      "workflow that has a create-business step, and unique among the organization's businesses.",
    example: 'crm-biz-1',
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  businessExternalId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Id of an existing business. No workflow accepts one yet: any value is refused with ' +
      '`BUSINESS_ID_NOT_ACCEPTED`.',
  })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}
