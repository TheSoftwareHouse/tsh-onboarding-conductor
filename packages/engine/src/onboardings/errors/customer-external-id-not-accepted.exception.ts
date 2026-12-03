import { BadRequestException } from '@nestjs/common';

export class CustomerExternalIdNotAcceptedException extends BadRequestException {
  static readonly apiDescription =
    'The start body carries a `customerExternalId`, but the workflow declares no step that creates a customer.';

  constructor() {
    super({
      code: 'CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED',
      message: 'CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED',
    });
  }
}
