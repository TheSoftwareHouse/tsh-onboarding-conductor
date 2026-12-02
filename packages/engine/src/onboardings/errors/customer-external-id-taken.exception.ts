import { ConflictException } from '@nestjs/common';

export class CustomerExternalIdTakenException extends ConflictException {
  static readonly apiDescription =
    'A customer of the organization already has this `customerExternalId`, at start or when the step creates the customer.';

  constructor() {
    super({
      code: 'CUSTOMER_EXTERNAL_ID_TAKEN',
      message: 'CUSTOMER_EXTERNAL_ID_TAKEN',
    });
  }
}
