/**
 * A customer-data delivery ran for an onboarding with no customer. The workflow validator refuses
 * such a workflow at load (ADR 0064 §3), so reaching this is a programming error.
 */
export class CustomerDataCustomerMissingError extends Error {
  constructor(public readonly stepName: string) {
    super(`customer data delivery ran with no customer for step=${stepName}`);
    this.name = 'CustomerDataCustomerMissingError';
  }
}
