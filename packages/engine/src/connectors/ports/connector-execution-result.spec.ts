import { ConnectorExecutionResult } from './connector-execution-result';
import { CustomerDataDeliveryFailedException } from '../errors/customer-data-delivery-failed.exception';

describe('ConnectorExecutionResult', () => {
  it('carries the customer data deliveries an accepted result reports', () => {
    const deliveries = [
      { connectorName: 'crm', connectorId: 'http_customer_data', deliveredAt: new Date() },
    ];

    const result = ConnectorExecutionResult.accepted(undefined, deliveries);

    expect(result.isAccepted()).toBe(true);
    expect(result.customerDataDeliveries).toBe(deliveries);
  });

  it('carries no deliveries by default', () => {
    expect(ConnectorExecutionResult.accepted().customerDataDeliveries).toBeUndefined();
  });
});

describe('CustomerDataDeliveryFailedException', () => {
  it('is a 502 with a fixed code and carries the reason and status', () => {
    const exception = new CustomerDataDeliveryFailedException('status', 503);

    expect(exception.getStatus()).toBe(502);
    expect(exception.getResponse()).toEqual({
      code: 'CUSTOMER_DATA_DELIVERY_FAILED',
      message: 'CUSTOMER_DATA_DELIVERY_FAILED',
    });
    expect(exception.reason).toBe('status');
    expect(exception.upstreamStatus).toBe(503);
  });
});
