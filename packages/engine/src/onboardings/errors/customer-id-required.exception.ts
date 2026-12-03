import { BadRequestException } from '@nestjs/common';

export class CustomerIdRequiredException extends BadRequestException {
  static readonly apiDescription =
    'The workflow requires an existing customer, and the start body carries no `customerId`.';

  constructor() {
    super({
      code: 'CUSTOMER_ID_REQUIRED',
      message: 'CUSTOMER_ID_REQUIRED',
    });
  }
}
