import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import { ConductorCustomerDataConnector } from './conductor-customer-data.connector';

const createInput = (
  customerId: string | null = 'customer-1',
  config: Record<string, unknown> = {},
) => ({
  declaration: { order: 1, config },
  execution: {
    organizationId: 'organization-1',
    onboardingId: 'onboarding-1',
    stepName: 'send-customer-data',
    customerId,
    customerExternalId: 'ext-1',
  },
  context: {},
  payload: { email: 'jane@example.com', nickname: null },
  payloadFieldSources: { email: 'email', nickname: 'nickname' },
});

describe('ConductorCustomerDataConnector', () => {
  const connector = new ConductorCustomerDataConnector();

  it('declares a customer_data_delivery adapter with no settings', () => {
    expect(connector.id).toBe('conductor_customer_data');
    expect(connector.name).toBe('conductor_customer_data');
    expect(connector.type).toBe('customer_data_delivery');
    expect(connector.settingsSchema.fields).toEqual([]);
  });

  it('returns the payload as keptCustomerData and nothing else', async () => {
    const result = await connector.execute(createInput());

    expect(result.status).toBe('accepted');
    expect(result.getKeptCustomerData()).toEqual({ email: 'jane@example.com', nickname: null });
    expect(result.metadata).toBeUndefined();
    expect(result.customerDataDeliveries).toBeUndefined();
  });

  it('throws when there is no customer', async () => {
    await expect(connector.execute(createInput(null))).rejects.toBeInstanceOf(
      CustomerDataCustomerMissingError,
    );
  });

  it('ignores the declaration config', async () => {
    const withConfig = await connector.execute(
      createInput('customer-1', { url: 'https://x.test' }),
    );
    const without = await connector.execute(createInput());

    expect(withConfig.getKeptCustomerData()).toEqual(without.getKeptCustomerData());
  });
});
