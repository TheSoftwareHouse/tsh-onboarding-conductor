import { NotFoundException } from '@nestjs/common';

export class BusinessNotFoundException extends NotFoundException {
  static readonly apiDescription =
    'No business with the given id exists in the organization, whether it was never created or belongs to another organization.';

  constructor() {
    super({
      code: 'BUSINESS_NOT_FOUND',
      message: 'BUSINESS_NOT_FOUND',
    });
  }
}
