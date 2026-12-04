import type { AgreementType } from '@/api/agreements/agreement-families';

/** Label the panel shows for each agreement type. */
export const AGREEMENT_TYPE_LABELS: Record<AgreementType, string> = {
  terms_and_conditions: 'Terms and conditions',
  privacy_notice: 'Privacy notice',
};
