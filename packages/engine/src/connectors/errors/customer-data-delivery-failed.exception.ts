import { BadGatewayException } from '@nestjs/common';
import type { CustomerDataDeliveryFailureReason } from '../ports/customer-data-delivery';

/**
 * The consumer's endpoint did not acknowledge the customer data. Carries the reason, and the
 * endpoint's response status (`upstreamStatus`, as `status` is taken by `HttpException`) when the
 * reason is `status`; never the endpoint's response or URL.
 */
export class CustomerDataDeliveryFailedException extends BadGatewayException {
  static readonly apiDescription =
    "The customer data could not be delivered to the consumer's endpoint; the step stays and " +
    'the submit can be repeated.';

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
