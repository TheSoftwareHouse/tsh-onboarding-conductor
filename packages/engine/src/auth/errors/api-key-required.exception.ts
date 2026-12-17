import { UnauthorizedException } from '@nestjs/common';

/**
 * The call carries no organization API key that verifies. One code for a missing, unknown,
 * revoked and disabled key, so a caller cannot probe which keys exist.
 */
export class ApiKeyRequiredException extends UnauthorizedException {
  static readonly apiDescription =
    'The call carries no valid organization API key: it is missing, unknown, revoked or disabled.';

  constructor() {
    super({
      code: 'API_KEY_REQUIRED',
      message: 'A valid organization API key is required.',
    });
  }
}
