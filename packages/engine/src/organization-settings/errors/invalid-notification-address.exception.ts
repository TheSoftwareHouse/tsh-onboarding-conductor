import { BadRequestException } from '@nestjs/common';

export class InvalidNotificationAddressException extends BadRequestException {
  static readonly apiDescription =
    'The general notification address is not an absolute http(s) URL without credentials or a fragment, or is plain http in production.';

  constructor() {
    super({
      code: 'INVALID_NOTIFICATION_ADDRESS',
      message: 'INVALID_NOTIFICATION_ADDRESS',
    });
  }
}
