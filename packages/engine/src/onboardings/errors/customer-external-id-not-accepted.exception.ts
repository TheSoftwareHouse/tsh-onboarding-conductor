import { BadRequestException } from '@nestjs/common';

export class CustomerExternalIdNotAcceptedException extends BadRequestException {
  static readonly apiDescription =
    'The start body carries an `externalId`, but the workflow declares no step that creates a customer.';

  constructor() {
    super({
      code: 'CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED',
      message: 'CUSTOMER_EXTERNAL_ID_NOT_ACCEPTED',
    });
  }
}
