import { NotFoundException } from '@nestjs/common';

export class CustomerNotFoundException extends NotFoundException {
  static readonly apiDescription =
    "No customer with the `customerId` in the start body exists in the onboarding's organization.";

  constructor() {
    super({
      code: 'CUSTOMER_NOT_FOUND',
      message: 'CUSTOMER_NOT_FOUND',
    });
  }
}
