import { NotFoundException } from '@nestjs/common';

export class CustomerNotFoundException extends NotFoundException {
  static readonly apiDescription =
    "No customer with the given id exists in the organization, whether it is a `customerId` in an onboarding's start body or the id of a customer route.";

  constructor() {
    super({
      code: 'CUSTOMER_NOT_FOUND',
      message: 'CUSTOMER_NOT_FOUND',
    });
  }
}
