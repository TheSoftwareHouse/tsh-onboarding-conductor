import type { ConfigService } from '@nestjs/config';
import type { ObjectStoragePort } from '../../../storage/object-storage.port';
import { ObjectStorageWriteError } from '../../../storage/errors/object-storage-write.error';
import type { ConnectorSettingsService } from '../../connector-settings.service';
import { ConnectorNotConfiguredException } from '../../errors/connector-not-configured.exception';
import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import { CustomerDataDeliveryFailedException } from '../../errors/customer-data-delivery-failed.exception';
import {
  CustomerDataCsvColumnClashError,
  CustomerDataFormatInvalidError,
  ObjectStorageCustomerDataConnector,
} from './object-storage-customer-data.connector';

const ENGINE_BUCKET = 'orchestrator-files';
const BUCKET = 'client-deliveries';

const createSettingsService = (values: Record<string, string>) =>
  ({
    resolve: jest.fn().mockResolvedValue({
      find: (key: string) => values[key],
      get: (key: string) => {
        if (values[key] === undefined) {
          throw new ConnectorNotConfiguredException('object_storage_customer_data', key);
        }

        return values[key];
      },
    }),
  }) as unknown as ConnectorSettingsService;

const createConfig = () =>
  ({
    getOrThrow: (key: string) => (key === 'STORAGE_S3_BUCKET' ? ENGINE_BUCKET : 5000),
  }) as unknown as ConfigService<never, true>;

const writeObject = jest.fn();

const createConnector = (values: Record<string, string> = { bucket: BUCKET, prefix: 'out' }) =>
  new ObjectStorageCustomerDataConnector(
    { writeObject } as unknown as ObjectStoragePort,
    createSettingsService(values),
    createConfig() as never,
  );

const createInput = (
  customerId: string | null = 'customer-1',
  config: Record<string, unknown> = { format: 'json' },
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
  payload: { email: 'jane@example.com' },
  payloadFieldSources: { email: 'email' },
});

describe('ObjectStorageCustomerDataConnector', () => {
  beforeEach(() => {
    writeObject.mockReset().mockResolvedValue(undefined);
  });

  it('declares a customer_data_delivery adapter with a bucket and a prefix, neither secret', () => {
    const connector = createConnector();

    expect(connector.id).toBe('object_storage_customer_data');
    expect(connector.type).toBe('customer_data_delivery');
    expect(connector.settingsSchema.fields).toEqual([
      { key: 'bucket', secret: false, required: true },
      { key: 'prefix', secret: false, required: false },
    ]);
  });

  it('writes the JSON envelope under the prefixed key and accepts', async () => {
    const result = await createConnector().execute(createInput());

    expect(result.isAccepted()).toBe(true);
    const input = writeObject.mock.calls[0][0];
    expect(input.bucket).toBe(BUCKET);
    expect(input.objectKey).toBe('out/customer-1/onboarding-1-send-customer-data.json');
    expect(input.contentType).toBe('application/json');
    expect(input.timeoutMs).toBe(5000);
    expect(JSON.parse(input.body.toString('utf8'))).toEqual({
      onboardingId: 'onboarding-1',
      customerId: 'customer-1',
      externalId: 'ext-1',
      data: { email: 'jane@example.com' },
    });
  });

  it('writes the CSV envelope with its content type', async () => {
    const result = await createConnector().execute(createInput('customer-1', { format: 'csv' }));

    expect(result.isAccepted()).toBe(true);
    const input = writeObject.mock.calls[0][0];
    expect(input.objectKey).toBe('out/customer-1/onboarding-1-send-customer-data.csv');
    expect(input.contentType).toBe('text/csv; charset=utf-8');
    expect(input.body.toString('utf8')).toBe(
      'onboardingId,customerId,externalId,email\r\nonboarding-1,customer-1,ext-1,jane@example.com\r\n',
    );
  });

  it('writes without a prefix to a bucket other than the engine bucket', async () => {
    await createConnector({ bucket: BUCKET }).execute(createInput());

    expect(writeObject.mock.calls[0][0].objectKey).toBe(
      'customer-1/onboarding-1-send-customer-data.json',
    );
  });

  it.each([
    ['a missing bucket', {}, 'bucket'],
    ['an invalid bucket', { bucket: 'A_B' }, 'bucket'],
    ['a traversing prefix', { bucket: BUCKET, prefix: '../x' }, 'prefix'],
    ['no prefix in the engine bucket', { bucket: ENGINE_BUCKET }, 'prefix'],
    [
      'a prefix under onboardings in the engine bucket',
      { bucket: ENGINE_BUCKET, prefix: 'onboardings/x' },
      'prefix',
    ],
  ])('refuses %s as not configured', async (_label, values, key) => {
    const error = await createConnector(values)
      .execute(createInput())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectorNotConfiguredException);
    expect((error as ConnectorNotConfiguredException).getResponse()).toMatchObject({
      connectorId: 'object_storage_customer_data',
      key,
    });
    expect(writeObject).not.toHaveBeenCalled();
  });

  it('refuses a customer that has not been created', async () => {
    await expect(createConnector().execute(createInput(null))).rejects.toBeInstanceOf(
      CustomerDataCustomerMissingError,
    );
    expect(writeObject).not.toHaveBeenCalled();
  });

  it.each([
    ['a timeout', new ObjectStorageWriteError('timeout'), 'timeout', undefined],
    ['a network error', new ObjectStorageWriteError('network'), 'network', undefined],
    ['a status', new ObjectStorageWriteError('status', 403), 'status', 403],
    ['an unexpected error', new Error(`secret ${BUCKET} detail`), 'network', undefined],
  ])('maps %s onto a value-free delivery failure', async (_label, failure, reason, status) => {
    writeObject.mockRejectedValue(failure);

    const error = await createConnector()
      .execute(createInput())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CustomerDataDeliveryFailedException);
    expect(error).toMatchObject({ reason, upstreamStatus: status });
    expect(
      JSON.stringify((error as CustomerDataDeliveryFailedException).getResponse()),
    ).not.toMatch(/secret|client-deliveries|customer-1/);
  });

  describe('validateDeclaration', () => {
    const declaration = (config: Record<string, unknown>) => ({ config }) as never;

    it.each(['json', 'csv'])('accepts format %s', (format) => {
      expect(() => createConnector().validateDeclaration(declaration({ format }))).not.toThrow();
    });

    it.each([{}, { format: 'xml' }, { format: 1 }])('refuses %j', (config) => {
      expect(() => createConnector().validateDeclaration(declaration(config))).toThrow(
        CustomerDataFormatInvalidError,
      );
    });

    it.each(['onboardingId', 'customerId', 'externalId'])(
      'refuses a csv fieldMapping key named %s',
      (key) => {
        const csvDeclaration = {
          config: { format: 'csv' },
          fieldMapping: { [key]: 'fullName' },
          optionalFieldMapping: {},
        } as never;

        expect(() => createConnector().validateDeclaration(csvDeclaration)).toThrow(
          CustomerDataCsvColumnClashError,
        );
      },
    );

    it('refuses a clash in the optional mapping too', () => {
      const csvDeclaration = {
        config: { format: 'csv' },
        fieldMapping: {},
        optionalFieldMapping: { customerId: 'note' },
      } as never;

      expect(() => createConnector().validateDeclaration(csvDeclaration)).toThrow(
        CustomerDataCsvColumnClashError,
      );
    });

    it('lets a json binding use an envelope name, since data is nested', () => {
      const jsonDeclaration = {
        config: { format: 'json' },
        fieldMapping: { customerId: 'fullName' },
        optionalFieldMapping: {},
      } as never;

      expect(() => createConnector().validateDeclaration(jsonDeclaration)).not.toThrow();
    });
  });
});
