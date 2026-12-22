import { createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { Webhook } from 'standardwebhooks';
import { NodeEnv } from '../../../config/environment.config';
import type { ConnectorSettingsService } from '../../connector-settings.service';
import { ConnectorNotConfiguredException } from '../../errors/connector-not-configured.exception';
import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import { CustomerDataDeliveryFailedException } from '../../errors/customer-data-delivery-failed.exception';
import { OutboundSigner } from '../../../signing-secrets/outbound-signer';
import type { SigningSecretsService } from '../../../signing-secrets/signing-secrets.service';
import { HttpCustomerDataConnector } from './http-customer-data.connector';

const ENDPOINT = 'https://client.example.com/customers';
const SIGNING_SECRET = `whsec_${Buffer.alloc(32, 1).toString('base64')}`;
const OTHER_SECRET = `whsec_${Buffer.alloc(32, 2).toString('base64')}`;

const createSigner = () => {
  const signingSecrets = {
    getOrCreateCurrent: jest
      .fn()
      .mockResolvedValue({ secret: SIGNING_SECRET, previousSecret: null, previousExpiresAt: null }),
  } as unknown as jest.Mocked<SigningSecretsService>;

  return { signingSecrets, signer: new OutboundSigner(signingSecrets) };
};

const createSettingsService = (values: Record<string, string>) =>
  ({
    resolve: jest.fn().mockResolvedValue({
      find: (key: string) => values[key],
      get: (key: string) => {
        if (values[key] === undefined) {
          throw new ConnectorNotConfiguredException('http_customer_data', key);
        }

        return values[key];
      },
    }),
  }) as unknown as ConnectorSettingsService;

const createConfig = (nodeEnv: NodeEnv) =>
  ({
    getOrThrow: (key: string) => (key === 'NODE_ENV' ? nodeEnv : 5000),
  }) as unknown as ConfigService<never, true>;

const createConnector = (
  values: Record<string, string> = { url: ENDPOINT },
  nodeEnv: NodeEnv = NodeEnv.DEVELOPMENT,
  signer: OutboundSigner = createSigner().signer,
) =>
  new HttpCustomerDataConnector(
    createSettingsService(values),
    createConfig(nodeEnv) as never,
    signer,
  );

const createInput = (customerId: string | null = 'customer-1') => ({
  declaration: { order: 1, config: {} },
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

describe('HttpCustomerDataConnector', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({ status: 200 });
    jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('declares a customer_data_delivery adapter with a url and a secret authorization header', () => {
    const connector = createConnector();

    expect(connector.type).toBe('customer_data_delivery');
    expect(connector.settingsSchema.fields).toEqual([
      { key: 'url', secret: false, required: true },
      { key: 'authorizationHeader', secret: true, required: false },
    ]);
  });

  it('posts the pinned body with the idempotency key and no Authorization when unset', async () => {
    const result = await createConnector().execute(createInput());

    expect(result.isAccepted()).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      onboardingId: 'onboarding-1',
      customerId: 'customer-1',
      externalId: 'ext-1',
      data: { email: 'jane@example.com' },
    });
    expect(init.headers.get('Content-Type')).toBe('application/json');
    expect(init.headers.get('Idempotency-Key')).toBe('onboarding-1:send-customer-data');
    expect(init.headers.has('Authorization')).toBe(false);
  });

  it('signs the sent body with the idempotency key plus the body hash as the webhook id', async () => {
    const { signer, signingSecrets } = createSigner();

    await createConnector({ url: ENDPOINT }, NodeEnv.DEVELOPMENT, signer).execute(createInput());

    const [, init] = fetchMock.mock.calls[0];
    const headers = Object.fromEntries(init.headers.entries()) as Record<string, string>;
    const bodyHash = createHash('sha256').update(init.body).digest('hex');
    expect(signingSecrets.getOrCreateCurrent).toHaveBeenCalledWith('organization-1');
    expect(headers['webhook-id']).toBe(`onboarding-1:send-customer-data:${bodyHash}`);
    expect(headers['idempotency-key']).toBe('onboarding-1:send-customer-data');
    expect(() => new Webhook(SIGNING_SECRET).verify(init.body, headers)).not.toThrow();
    expect(() => new Webhook(OTHER_SECRET).verify(init.body, headers)).toThrow();
    expect(() => new Webhook(SIGNING_SECRET).verify(`${init.body} `, headers)).toThrow();
  });

  it('keeps the webhook id for the same body and changes it, under the same idempotency key, for corrected data', async () => {
    const { signer } = createSigner();
    const connector = createConnector({ url: ENDPOINT }, NodeEnv.DEVELOPMENT, signer);
    const corrected = { ...createInput(), payload: { email: 'jane.doe@example.com' } };

    await connector.execute(createInput());
    await connector.execute(createInput());
    await connector.execute(corrected);

    const sent = fetchMock.mock.calls.map(([, init]) => init.headers as Headers);
    expect(sent[1].get('webhook-id')).toBe(sent[0].get('webhook-id'));
    expect(sent[2].get('webhook-id')).not.toBe(sent[0].get('webhook-id'));
    expect(sent[2].get('Idempotency-Key')).toBe(sent[0].get('Idempotency-Key'));
  });

  it('makes no request and throws a value-free signing failure when signing fails', async () => {
    const { signer, signingSecrets } = createSigner();
    signingSecrets.getOrCreateCurrent.mockRejectedValue(new Error('signing store down'));

    const failure = await createConnector({ url: ENDPOINT }, NodeEnv.DEVELOPMENT, signer)
      .execute(createInput())
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CustomerDataDeliveryFailedException);
    expect(failure).toMatchObject({ reason: 'signing', upstreamStatus: undefined });
    expect(JSON.stringify(failure)).not.toContain('signing store down');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the configured authorization header verbatim', async () => {
    await createConnector({ url: ENDPOINT, authorizationHeader: 'Bearer token-1' }).execute(
      createInput(),
    );

    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer token-1');
  });

  it('accepts any 2xx', async () => {
    fetchMock.mockResolvedValue({ status: 204 });

    await expect(createConnector().execute(createInput())).resolves.toMatchObject({
      status: 'accepted',
    });
  });

  it.each([503, 302, 400])('throws a status failure carrying %i', async (status) => {
    fetchMock.mockResolvedValue({ status });

    await expect(createConnector().execute(createInput())).rejects.toMatchObject({
      reason: 'status',
      upstreamStatus: status,
    });
  });

  it('throws a timeout failure when the request is aborted by the timeout', async () => {
    fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));

    await expect(createConnector().execute(createInput())).rejects.toMatchObject({
      reason: 'timeout',
    });
  });

  it('throws a network failure when fetch rejects, without leaking the error or URL', async () => {
    fetchMock.mockRejectedValue(new TypeError(`fetch failed ${ENDPOINT}`));

    const failure = await createConnector()
      .execute(createInput())
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CustomerDataDeliveryFailedException);
    expect(failure).toMatchObject({ reason: 'network', upstreamStatus: undefined });
    expect(JSON.stringify((failure as Error).message)).not.toContain('example.com');
  });

  it('is not configured without a url', async () => {
    await expect(createConnector({}).execute(createInput())).rejects.toBeInstanceOf(
      ConnectorNotConfiguredException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    'not a url',
    'ftp://client.example.com/customers',
    'https://user:secret@client.example.com/customers',
    'https://client.example.com/customers#fragment',
  ])('is not configured for the url %s', async (url) => {
    await expect(createConnector({ url }).execute(createInput())).rejects.toBeInstanceOf(
      ConnectorNotConfiguredException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses plain http in production', async () => {
    const connector = createConnector({ url: 'http://client.example.com/c' }, NodeEnv.PRODUCTION);

    await expect(connector.execute(createInput())).rejects.toBeInstanceOf(
      ConnectorNotConfiguredException,
    );
  });

  it('allows https in production', async () => {
    const result = await createConnector({ url: ENDPOINT }, NodeEnv.PRODUCTION).execute(
      createInput(),
    );

    expect(result.isAccepted()).toBe(true);
  });

  it('allows plain http to a non-loopback host outside production', async () => {
    const result = await createConnector({ url: 'http://client.example.com/c' }).execute(
      createInput(),
    );

    expect(result.isAccepted()).toBe(true);
  });

  it('refuses a null customerId as an internal error', async () => {
    await expect(createConnector().execute(createInput(null))).rejects.toBeInstanceOf(
      CustomerDataCustomerMissingError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
