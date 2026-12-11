import { NotFoundException } from '@nestjs/common';

/** The `key` a caller named matches no agreement family. */
export class AgreementFamilyNotFoundException extends NotFoundException {
  static readonly apiDescription = 'No agreement family has this key.';

  constructor() {
    super({
      code: 'AGREEMENT_FAMILY_NOT_FOUND',
      message: 'AGREEMENT_FAMILY_NOT_FOUND',
    });
  }
}
