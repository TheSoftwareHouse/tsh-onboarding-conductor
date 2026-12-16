/** A customer's identity document expiry; `expiresAt` is a `YYYY-MM-DD` date. */
export type DocumentExpiry = { readonly expiresAt: string } | { readonly termless: true };

/** The customer values a transition's `when` may read through a `customer` leaf. */
export type CustomerEssentials = Readonly<{
  documentExpiry: DocumentExpiry | null;
  acceptedAgreementKeys: readonly string[];
}>;

export const CUSTOMER_CONDITION_DOCUMENT_EXPIRY = 'documentExpiry';
export const CUSTOMER_CONDITION_DOCUMENT_VALID_DAYS = 'documentValidDays';
export const CUSTOMER_CONDITION_AGREEMENT_ACCEPTED = 'agreementAccepted';

export const CUSTOMER_CONDITION_SUBJECTS = [
  CUSTOMER_CONDITION_DOCUMENT_EXPIRY,
  CUSTOMER_CONDITION_DOCUMENT_VALID_DAYS,
  CUSTOMER_CONDITION_AGREEMENT_ACCEPTED,
] as const;

export type CustomerConditionSubject = (typeof CUSTOMER_CONDITION_SUBJECTS)[number];
