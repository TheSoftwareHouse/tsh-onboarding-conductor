import { BadRequestException } from '@nestjs/common';

export class BusinessIdNotAcceptedException extends BadRequestException {
  static readonly apiDescription =
    'The start body carries a `businessId`, and no workflow mode accepts an existing business yet.';

  constructor() {
    super({
      code: 'BUSINESS_ID_NOT_ACCEPTED',
      message: 'BUSINESS_ID_NOT_ACCEPTED',
    });
  }
}
