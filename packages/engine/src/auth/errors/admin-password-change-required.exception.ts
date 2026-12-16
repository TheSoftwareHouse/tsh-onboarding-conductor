import { ForbiddenException } from '@nestjs/common';

export const ADMIN_PASSWORD_CHANGE_REQUIRED_CODE = 'ADMIN_PASSWORD_CHANGE_REQUIRED';

/** The operator signed in with a password they did not choose and must replace it before anything else (ADR 0074). */
export class AdminPasswordChangeRequiredException extends ForbiddenException {
  static readonly apiDescription =
    'The operator signed in with a password they did not choose and must replace it before anything else.';

  constructor() {
    super({
      code: ADMIN_PASSWORD_CHANGE_REQUIRED_CODE,
      message: 'Change your password before doing anything else.',
    });
  }
}
