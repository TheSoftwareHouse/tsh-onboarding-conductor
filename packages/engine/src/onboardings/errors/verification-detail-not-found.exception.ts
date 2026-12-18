import { NotFoundException } from '@nestjs/common';

export class VerificationDetailNotFoundException extends NotFoundException {
  static readonly apiDescription =
    'The onboarding has no provider verification detail to read: no provider check was ever ' +
    'opened for it, or the connector that opened it cannot read its detail back.';

  constructor() {
    super({
      code: 'VERIFICATION_DETAIL_NOT_FOUND',
      message: 'VERIFICATION_DETAIL_NOT_FOUND',
    });
  }
}
