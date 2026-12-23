import { ConflictException } from '@nestjs/common';

export class NotificationAddressNotSetException extends ConflictException {
  static readonly apiDescription =
    "The notification was not sent because the organization has no general notification address, and none is set yet: set one in the organization's settings, then resend.";

  constructor() {
    super({
      code: 'NOTIFICATION_ADDRESS_NOT_SET',
      message: 'NOTIFICATION_ADDRESS_NOT_SET',
    });
  }
}
