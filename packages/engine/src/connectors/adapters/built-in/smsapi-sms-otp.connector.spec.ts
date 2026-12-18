import { ConfigService } from '@nestjs/config';
import type { OtpChallengesConnection } from '../../otp-challenges.connection';
import { AppConfig } from '../../../config/app.config';
import type { ConnectorSettingsService } from '../../connector-settings.service';
import { ConnectorNotConfiguredException } from '../../errors/connector-not-configured.exception';
import { OtpDeliveryFailedException } from '../../errors/otp-delivery-failed.exception';
import type { OtpChallengesRepository } from '../../otp-challenges.repository';
import type { ConnectorExecutionInput } from '../../ports/connector-adapter.port';
import { ConnectorExecutionMetadataFlag } from '../../ports/connector-execution-result';
import { OTP_SMS_BODY_PREFIX } from './otp/otp-sms-body';
import { SmsapiSmsOtpConnector } from './smsapi-sms-otp.connector';

const CONNECTOR_ID = 'smsapi_sms_otp';

const API_TOKEN = 'api-token';
const RECIPIENT = '+48500600700';
const TIMEOUT_MS = 1000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;
const SMSAPI_NO_VALID_NUMBER = 13;
/** An SMSAPI error about the account, not the number: the sender name is not verified. */
const SMSAPI_INVALID_SENDER = 14;

const smsapiResponse = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const smsapiAccepted = (): Response =>
  smsapiResponse(HTTP_OK, {
    count: 1,
    list: [{ id: '1', points: 0.16, number: '48500600700', status: 'QUEUE', error: null }],
  });

const smsapiError = (error: number, status = HTTP_BAD_REQUEST): Response =>
  smsapiResponse(status, { error, message: 'refused' });

const createConfigService = () =>
  ({
    getOrThrow: jest.fn((key: string) => (key === 'OTP_SMS_TIMEOUT_MS' ? TIMEOUT_MS : undefined)),
  }) as unknown as ConfigService<AppConfig, true>;

const createSettingsService = (values: Record<string, string> = { apiToken: API_TOKEN }) => {
  const resolve = jest.fn().mockResolvedValue({
    find: (key: string) => values[key],
    get: (key: string) => {
      if (values[key] === undefined) {
        throw new ConnectorNotConfiguredException(CONNECTOR_ID, key);
      }

      return values[key];
    },
  });

  return { resolve, service: { resolve } as unknown as ConnectorSettingsService };
};

const createRepository = () => ({
  find: jest.fn().mockResolvedValue(null),
  save: jest.fn().mockResolvedValue({}),
});

const createConnector = (settingsService = createSettingsService().service) => {
  const repository = createRepository();
  const connector = new SmsapiSmsOtpConnector(
    { getManager: async () => ({}) } as unknown as OtpChallengesConnection,
    repository as unknown as OtpChallengesRepository,
    createConfigService(),
    settingsService,
  );

  return { connector, repository };
};

const send = (): ConnectorExecutionInput => ({
  declaration: { order: 0, config: { operation: 'send', channel: 'sms' } },
  execution: {
    onboardingId: 'onb-1',
    stepName: 'send_code',
    customerId: null,
    customerExternalId: null,
  },
  context: {},
  payload: { recipient: RECIPIENT },
  payloadFieldSources: { recipient: 'phoneNumber' },
});

const sentParams = (fetchMock: jest.Mock): URLSearchParams => {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return new URLSearchParams(init.body as string);
};

const deliveredCode = (fetchMock: jest.Mock): string =>
  (sentParams(fetchMock).get('message') ?? '').slice(OTP_SMS_BODY_PREFIX.length + 1, -1);

describe('SmsapiSmsOtpConnector', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    jest.spyOn(global, 'fetch').mockImplementation(fetchMock);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is an sms otp_verification connector whose only required setting is the secret token', () => {
    const { connector } = createConnector();

    expect(connector).toMatchObject({
      id: CONNECTOR_ID,
      name: CONNECTOR_ID,
      type: 'otp_verification',
      channel: 'sms',
    });
    const { fields } = connector.settingsSchema;
    expect(fields.map((field) => field.key)).toEqual(['apiToken', 'senderName', 'apiHost']);
    expect(fields.filter((field) => field.required).map((field) => field.key)).toEqual([
      'apiToken',
    ]);
    expect(fields.filter((field) => field.secret).map((field) => field.key)).toEqual(['apiToken']);
  });

  it.each([
    ['api.smsapi.pl', true],
    ['api2.smsapi.pl', true],
    ['api.smsapi.com', true],
    ['api2.smsapi.com', true],
    ['api.smsapi.pl.evil.example', false],
    ['https://api.smsapi.pl', false],
    ['evil.example', false],
  ])('accepts %s as apiHost: %s', (host, accepted) => {
    const { connector } = createConnector();
    const apiHost = connector.settingsSchema.fields.find((field) => field.key === 'apiHost');

    expect(apiHost?.pattern?.test(host)).toBe(accepted);
  });

  it('posts the message to sms.do on the default host with the bearer token', async () => {
    const accepted = smsapiAccepted();
    fetchMock.mockResolvedValue(accepted);
    const { resolve, service } = createSettingsService();
    const { connector, repository } = createConnector(service);

    expect((await connector.execute(send())).isAccepted()).toBe(true);

    expect(resolve).toHaveBeenCalledWith(connector);
    expect(repository.save).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.smsapi.pl/sms.do');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: `Bearer ${API_TOKEN}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const params = sentParams(fetchMock);
    expect(params.get('to')).toBe('48500600700');
    expect(params.get('message')).toBe(`${OTP_SMS_BODY_PREFIX} ${deliveredCode(fetchMock)}.`);
    expect(deliveredCode(fetchMock)).toMatch(/^\d{6}$/);
    expect(params.get('format')).toBe('json');
    expect(params.get('encoding')).toBe('utf-8');
    expect(params.has('from')).toBe(false);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(accepted.bodyUsed).toBe(true);
  });

  it('sends the configured sender name to the configured host', async () => {
    fetchMock.mockResolvedValue(smsapiAccepted());
    const { connector } = createConnector(
      createSettingsService({
        apiToken: API_TOKEN,
        senderName: 'Conductor',
        apiHost: 'api.smsapi.com',
      }).service,
    );

    expect((await connector.execute(send())).isAccepted()).toBe(true);

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.smsapi.com/sms.do');
    expect(sentParams(fetchMock).get('from')).toBe('Conductor');
  });

  it('refuses a stored host that is not one of SMSAPI’s, without sending the token', async () => {
    const { connector, repository } = createConnector(
      createSettingsService({ apiToken: API_TOKEN, apiHost: 'evil.example' }).service,
    );

    await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
  });

  it.each([
    ['a 400', HTTP_BAD_REQUEST],
    ['a 200', HTTP_OK],
  ])(
    'fails as retryable invalid data on the recipient field when SMSAPI refuses the number with %s',
    async (_label, status) => {
      fetchMock.mockResolvedValue(smsapiError(SMSAPI_NO_VALID_NUMBER, status));
      const { connector, repository } = createConnector();

      const result = await connector.execute(send());

      expect(result.isInvalidData()).toBe(true);
      expect(result.errors).toEqual({ phoneNumber: ['INVALID'] });
      expect(result.metadata).toEqual({
        [ConnectorExecutionMetadataFlag.RETRYABLE_INVALID_DATA]: true,
      });
      expect(repository.save).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a 400', HTTP_BAD_REQUEST],
    ['a 200', HTTP_OK],
  ])(
    'throws OtpDeliveryFailedException on an error about the account answered with %s, consuming the body',
    async (_label, status) => {
      const refused = smsapiError(SMSAPI_INVALID_SENDER, status);
      fetchMock.mockResolvedValue(refused);
      const { connector, repository } = createConnector();

      await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
      expect(refused.bodyUsed).toBe(true);
      expect(repository.save).not.toHaveBeenCalled();
    },
  );

  it('throws OtpDeliveryFailedException on a 200 whose error is not a number', async () => {
    fetchMock.mockResolvedValue(
      smsapiResponse(HTTP_OK, { error: 'authorization_failed', message: 'refused' }),
    );
    const { connector, repository } = createConnector();

    await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('throws OtpDeliveryFailedException on a 200 whose body is not JSON', async () => {
    fetchMock.mockResolvedValue(new Response('<html>proxy</html>', { status: HTTP_OK }));
    const { connector, repository } = createConnector();

    await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('throws OtpDeliveryFailedException on a 5xx whose body is not JSON', async () => {
    fetchMock.mockResolvedValue(
      new Response('upstream down', { status: HTTP_SERVICE_UNAVAILABLE }),
    );
    const { connector, repository } = createConnector();

    await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('throws OtpDeliveryFailedException on a network failure', async () => {
    fetchMock.mockRejectedValue(new Error('socket hang up'));
    const { connector, repository } = createConnector();

    await expect(connector.execute(send())).rejects.toBeInstanceOf(OtpDeliveryFailedException);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('throws ConnectorNotConfiguredException when the token is missing, without calling SMSAPI', async () => {
    const { connector } = createConnector(createSettingsService({}).service);

    await expect(connector.execute(send())).rejects.toBeInstanceOf(ConnectorNotConfiguredException);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
