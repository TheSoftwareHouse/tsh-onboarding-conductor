import { NotFoundException } from '@nestjs/common';

export class UndeliveredNotificationNotFoundException extends NotFoundException {
  static readonly apiDescription =
    "No undelivered notification has this event ID in the organization: the ID is unknown, belongs to another organization's notification, was already delivered, or is being sent right now.";

  constructor() {
    super({
      code: 'UNDELIVERED_NOTIFICATION_NOT_FOUND',
      message: 'UNDELIVERED_NOTIFICATION_NOT_FOUND',
    });
  }
}
