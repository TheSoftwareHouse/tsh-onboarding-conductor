import { ApiProperty } from '@nestjs/swagger';
import type { AgreementType } from '../../agreements/agreement.types';
import { AGREEMENT_TYPE_ENUM } from '../../openapi/api-enums';
import type { CustomerAcceptedAgreementRow } from '../customers.repository';

/** One agreement version a customer accepted, in one onboarding. */
export class CustomerAgreementResponseDto {
  @ApiProperty({ description: "The agreement's key.", example: 'terms' })
  key!: string;

  @ApiProperty({ ...AGREEMENT_TYPE_ENUM })
  type!: AgreementType;

  @ApiProperty({ description: 'The version that was accepted.', example: 2 })
  version!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When this version was accepted.',
  })
  acceptedAt!: string;

  @ApiProperty({ format: 'uuid', description: 'The onboarding in which it was accepted.' })
  onboardingId!: string;
}

/** Every accepted agreement version of a customer, newest acceptance first. */
export class ListCustomerAgreementsResponseDto {
  @ApiProperty({ type: () => CustomerAgreementResponseDto, isArray: true })
  items!: CustomerAgreementResponseDto[];
}

export function toCustomerAgreementResponse(
  row: CustomerAcceptedAgreementRow,
): CustomerAgreementResponseDto {
  return {
    key: row.key,
    type: row.type,
    version: row.version,
    acceptedAt: row.acceptedAt.toISOString(),
    onboardingId: row.onboardingId,
  };
}
