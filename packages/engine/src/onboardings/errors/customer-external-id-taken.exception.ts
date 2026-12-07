import { ConflictException } from '@nestjs/common';

export class CustomerExternalIdTakenException extends ConflictException {
  static readonly apiDescription =
    'A customer of the organization, or an open onboarding that has not created its customer yet, already holds this external ID. Raised for a `customerExternalId` at start, when the step creates the customer, and when a customer route sets the ID.';

  constructor() {
    super({
      code: 'CUSTOMER_EXTERNAL_ID_TAKEN',
      message: 'CUSTOMER_EXTERNAL_ID_TAKEN',
    });
  }
}
