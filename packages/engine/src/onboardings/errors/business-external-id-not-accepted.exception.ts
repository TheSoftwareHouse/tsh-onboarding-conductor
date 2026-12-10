import { BadRequestException } from '@nestjs/common';

export class BusinessExternalIdNotAcceptedException extends BadRequestException {
  static readonly apiDescription =
    'The start body carries a `businessExternalId`, but the workflow declares no step that creates a business.';

  constructor() {
    super({
      code: 'BUSINESS_EXTERNAL_ID_NOT_ACCEPTED',
      message: 'BUSINESS_EXTERNAL_ID_NOT_ACCEPTED',
    });
  }
}
