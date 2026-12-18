import { NotFoundException } from '@nestjs/common';

export class VerificationImageNotFoundException extends NotFoundException {
  static readonly apiDescription =
    'The onboarding has no readable verification image with this id: the onboarding is unknown ' +
    'or belongs to another organization, no provider check was opened for it, its connector ' +
    'cannot read images back, or the provider holds no such image.';

  constructor() {
    super({
      code: 'VERIFICATION_IMAGE_NOT_FOUND',
      message: 'VERIFICATION_IMAGE_NOT_FOUND',
    });
  }
}
