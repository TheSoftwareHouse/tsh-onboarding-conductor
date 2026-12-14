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

describe('ConnectorExecutionResult document expiry', () => {
  it('carries the expiry an accepted result reports', () => {
    const result = ConnectorExecutionResult.accepted(undefined, undefined, {
      expiresAt: '2030-01-31',
    });

    expect(result.getDocumentExpiry()).toEqual({ expiresAt: '2030-01-31' });
  });

  it('reports null when none was given', () => {
    expect(ConnectorExecutionResult.accepted().getDocumentExpiry()).toBeNull();
  });

  it('keeps the expiry when earlier deliveries are added', () => {
    const result = ConnectorExecutionResult.accepted(undefined, undefined, {
      termless: true,
    }).withCustomerDataDeliveries([]);

    expect(result.getDocumentExpiry()).toEqual({ termless: true });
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
