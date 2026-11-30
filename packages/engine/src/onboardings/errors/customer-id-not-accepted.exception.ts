import { BadRequestException } from '@nestjs/common';

export class CustomerIdNotAcceptedException extends BadRequestException {
  static readonly apiDescription =
    'The start body carries a `customerId`, and no workflow mode accepts an existing customer yet.';

  constructor() {
    super({
      code: 'CUSTOMER_ID_NOT_ACCEPTED',
      message: 'CUSTOMER_ID_NOT_ACCEPTED',
    });
  }
}
