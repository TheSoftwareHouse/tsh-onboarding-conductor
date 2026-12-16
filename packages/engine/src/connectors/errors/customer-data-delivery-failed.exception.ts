import { BadGatewayException } from '@nestjs/common';
import type { CustomerDataDeliveryFailureReason } from '../ports/customer-data-delivery';

/**
 * The destination — an HTTP endpoint or an object-storage bucket — did not acknowledge the
 * customer data. Carries the reason, and the destination's response status (`upstreamStatus`, as
 * `status` is taken by `HttpException`) when the reason is `status`; never the destination's
 * response, URL or bucket.
 */
export class CustomerDataDeliveryFailedException extends BadGatewayException {
  static readonly apiDescription =
    'The customer data could not be delivered to the destination, an HTTP endpoint or an ' +
    'object-storage bucket; the step stays and the submit can be repeated.';

  constructor(
    readonly reason: CustomerDataDeliveryFailureReason,
    readonly upstreamStatus?: number,
  ) {
    super({
      code: 'CUSTOMER_DATA_DELIVERY_FAILED',
      message: 'CUSTOMER_DATA_DELIVERY_FAILED',
    });
  }
}
