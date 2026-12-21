import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DEFAULT_CONNECTOR_RETRY, type NormalizedWorkflowConnectorFallback } from '@tsh/ddl-schema';
import { Webhook } from 'standardwebhooks';
import type { AppConfig } from '../../../config/app.config';
import { OutboundSigner } from '../../../signing-secrets/outbound-signer';
import type { SigningSecretsService } from '../../../signing-secrets/signing-secrets.service';
import { HttpConnectorConfigInvalidError } from '../../errors/http-connector-config-invalid.error';
import { HttpConnectorRequestFailedError } from '../../errors/http-connector-request-failed.error';
import type { ConnectorExecutionInput } from '../../ports/connector-adapter.port';
import { ConnectorExecutionMetadataFlag } from '../../ports/connector-execution-result';
import { HttpRequestConnector } from './http-request.connector';

const SECRETS = JSON.stringify({
  kycProvider: { baseUrl: 'https://api.example.com', token: 'secret-token' },
});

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

const createConnector = (
  secrets: string = SECRETS,
  signer: OutboundSigner = createSigner().signer,
): HttpRequestConnector => {
  const configService = {
    get: jest.fn().mockReturnValue(secrets),
    getOrThrow: jest.fn().mockReturnValue(5000),
  } as unknown as ConfigService<AppConfig, true>;

  return new HttpRequestConnector(configService, signer);
};

const createInput = (
  config: Record<string, unknown>,
  overrides: Partial<ConnectorExecutionInput> = {},
): ConnectorExecutionInput => ({
  declaration: { order: 1, config },
  execution: {
    organizationId: 'organization-1',
    onboardingId: 'onboarding-1',
    stepName: 'collect_customer',
    customerId: null,
    customerExternalId: null,
  },
  context: { email: 'user@example.com', age: 42 },
  payload: { customerEmail: 'user@example.com', customerAge: 42 },
  payloadFieldSources: { customerEmail: 'email', customerAge: 'age' },
  ...overrides,
});

const createDeclaration = (
  config: Record<string, unknown>,
): NormalizedWorkflowConnectorFallback => ({
  name: 'kyc_provider',
  id: 'http_request',
  type: 'custom',
  canReject: false,
  optionalFieldMapping: {},
  async: false,
  order: 1,
  fieldMapping: { customerEmail: 'email', customerAge: 'age' },
  retry: DEFAULT_CONNECTOR_RETRY,
  config,
});

const jsonResponse = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const fullConfig = {
  request: {
    method: 'POST',
    url: '{{secrets.kycProvider.baseUrl}}/v1/customers',
    headers: { Authorization: 'Bearer {{secrets.kycProvider.token}}' },
    query: { locale: 'en', onboarding: '{{execution.onboardingId}}' },
    body: { email: '{{payload.customerEmail}}', age: '{{payload.customerAge}}' },
  },
};

describe('HttpRequestConnector', () => {
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  const lastRequest = () => {
    const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1];

    return { url: url as URL, init: init as RequestInit & { headers: Headers } };
  };

  describe('validateDeclaration', () => {
    it('accepts a valid declaration', () => {
      expect(() =>
        createConnector().validateDeclaration(createDeclaration(fullConfig)),
      ).not.toThrow();
    });

    it('rejects a declaration whose config is invalid', () => {
      expect(() =>
        createConnector().validateDeclaration(createDeclaration({ request: { method: 'POST' } })),
      ).toThrow(HttpConnectorConfigInvalidError);
    });

    it('names the connector in the failure message', () => {
      expect(() =>
        createConnector().validateDeclaration(createDeclaration({ request: { method: 'POST' } })),
      ).toThrow('(connector kyc_provider)');
    });
  });

  describe('execute', () => {
    it('sends the configured method, url, query, headers and body', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200, { status: 'OK' }));

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.isAccepted()).toBe(true);

      const { url, init } = lastRequest();
      expect(url.toString()).toBe(
        'https://api.example.com/v1/customers?locale=en&onboarding=onboarding-1',
      );
      expect(init.method).toBe('POST');
      expect(init.headers.get('Authorization')).toBe('Bearer secret-token');
      expect(init.headers.get('Content-Type')).toBe('application/json');
      expect(JSON.parse(init.body as string)).toEqual({ email: 'user@example.com', age: 42 });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('sends the whole mapped payload when no body is configured', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput({ request: { method: 'POST', url: 'https://api.example.com/v1/customers' } }),
      );

      expect(JSON.parse(lastRequest().init.body as string)).toEqual({
        customerEmail: 'user@example.com',
        customerAge: 42,
      });
    });

    it('sends no body for a bodyless method', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput({ request: { method: 'GET', url: 'https://api.example.com/v1/status' } }),
      );

      const { init } = lastRequest();
      expect(init.body).toBeUndefined();
      expect(init.headers.get('Content-Type')).toBeNull();
    });

    it('omits query parameters that resolve to null', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput(
          {
            request: {
              method: 'GET',
              url: 'https://api.example.com/v1/status',
              query: { ref: '{{payload.customerRef}}', locale: 'en' },
            },
          },
          {
            payload: { customerRef: null },
            payloadFieldSources: { customerRef: 'ref' },
          },
        ),
      );

      expect(lastRequest().url.toString()).toBe('https://api.example.com/v1/status?locale=en');
    });

    it('lets a configured Content-Type header win over the default', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput({
          request: {
            method: 'POST',
            url: 'https://api.example.com/v1/customers',
            headers: { 'content-type': 'application/vnd.api+json' },
          },
        }),
      );

      expect(lastRequest().init.headers.get('Content-Type')).toBe('application/vnd.api+json');
    });

    it('uses the configured timeout over the configured default', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput({
          request: { method: 'GET', url: 'https://api.example.com/v1/status', timeoutMs: 1200 },
        }),
      );
      expect(timeoutSpy).toHaveBeenLastCalledWith(1200);

      await createConnector().execute(
        createInput({ request: { method: 'GET', url: 'https://api.example.com/v1/status' } }),
      );
      expect(timeoutSpy).toHaveBeenLastCalledWith(5000);
    });

    it.each([200, 201, 204])('accepts a %i response', async (status) => {
      fetchSpy.mockResolvedValue(new Response(null, { status }));

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.isAccepted()).toBe(true);
    });

    it('maps a 4xx body onto retryable field errors keyed by workflow field', async () => {
      fetchSpy.mockResolvedValue(
        jsonResponse(422, { errors: { customerEmail: ['ALREADY_REGISTERED'] } }),
      );

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.isInvalidData()).toBe(true);
      expect(result.errors).toEqual({ email: ['ALREADY_REGISTERED'] });
      expect(result.metadata).toEqual({
        [ConnectorExecutionMetadataFlag.RETRYABLE_INVALID_DATA]: true,
      });
    });

    it('reads field errors from a nested errorsPath', async () => {
      fetchSpy.mockResolvedValue(
        jsonResponse(400, { data: { fieldErrors: { customerAge: ['TOO_YOUNG'] } } }),
      );

      const result = await createConnector().execute(
        createInput({
          ...fullConfig,
          response: { errorsPath: 'data.fieldErrors' },
        }),
      );

      expect(result.errors).toEqual({ age: ['TOO_YOUNG'] });
    });

    it('accepts a single string message and passes unmapped keys through', async () => {
      fetchSpy.mockResolvedValue(
        jsonResponse(422, { errors: { customerEmail: 'INVALID', other: ['UNMAPPED'] } }),
      );

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.errors).toEqual({ email: ['INVALID'], other: ['UNMAPPED'] });
    });

    it.each([
      ['an empty body', undefined],
      ['a body without the errors object', { message: 'nope' }],
      ['an errors object with no usable messages', { errors: { customerEmail: 5 } }],
    ])('falls back to a generic error for %s', async (_label, body) => {
      fetchSpy.mockResolvedValue(jsonResponse(400, body));

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.isInvalidData()).toBe(true);
      expect(result.errors).toEqual({ _connector: ['HTTP_CONNECTOR_REQUEST_REJECTED'] });
    });

    it('falls back to a generic error for a non-JSON body', async () => {
      fetchSpy.mockResolvedValue(new Response('<html>nope</html>', { status: 403 }));

      const result = await createConnector().execute(createInput(fullConfig));

      expect(result.errors).toEqual({ _connector: ['HTTP_CONNECTOR_REQUEST_REJECTED'] });
    });

    it('throws for a 4xx status listed in response.errorStatuses', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(401, { errors: { customerEmail: ['NOPE'] } }));

      await expect(
        createConnector().execute(
          createInput({ ...fullConfig, response: { errorStatuses: [401, 403] } }),
        ),
      ).rejects.toThrow(HttpConnectorRequestFailedError);
    });

    it('throws for a 5xx response', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(503));

      await expect(createConnector().execute(createInput(fullConfig))).rejects.toThrow(
        'unexpected response status 503',
      );
    });

    it('throws when the request cannot be sent', async () => {
      fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(createConnector().execute(createInput(fullConfig))).rejects.toThrow(
        'http_request connector call failed for step=collect_customer: ECONNREFUSED',
      );
    });

    it('throws when the request times out', async () => {
      fetchSpy.mockRejectedValue(
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
      );

      await expect(createConnector().execute(createInput(fullConfig))).rejects.toThrow(
        HttpConnectorRequestFailedError,
      );
    });

    it('throws when a placeholder cannot be resolved at execution time', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await expect(
        createConnector().execute(
          createInput(
            {
              request: {
                method: 'GET',
                url: 'https://api.example.com/v1/customers/{{payload.customerEmail}}',
              },
            },
            { payload: {}, payloadFieldSources: { customerEmail: 'email' } },
          ),
        ),
      ).rejects.toThrow('request.url could not be resolved');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('keeps an execution value inside one path segment of the request url', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(
        createInput(
          {
            request: {
              method: 'GET',
              url: 'https://api.example.com/v1/customers/{{execution.customerExternalId}}',
              query: { onboarding: '{{execution.onboardingId}}' },
            },
          },
          {
            execution: {
              organizationId: 'organization-1',
              onboardingId: 'onboarding-1',
              stepName: 'collect_customer',
              customerId: null,
              customerExternalId: 'a/b?c#d..',
            },
          },
        ),
      );

      const { url } = lastRequest();

      expect(url.pathname).toBe('/v1/customers/a%2Fb%3Fc%23d..');
      expect(url.search).toBe('?onboarding=onboarding-1');
      expect(url.hash).toBe('');
    });

    it('does not log resolved secrets', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      fetchSpy.mockResolvedValue(jsonResponse(200));

      await createConnector().execute(createInput(fullConfig));

      const loggedMessages = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
      expect(loggedMessages).toContain('method=POST');
      expect(loggedMessages).not.toContain('secret-token');
      expect(loggedMessages).not.toContain('https://api.example.com');
    });
  });
  describe('signing', () => {
    const signedConfig = {
      request: {
        method: 'POST',
        url: 'https://client.example.com/customers',
        body: { onboardingId: '{{execution.onboardingId}}' },
        sign: true,
      },
    };

    it('signs the exact body sent, with the step and the body hash as the webhook id', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));
      const { signer, signingSecrets } = createSigner();

      await createConnector(SECRETS, signer).execute(createInput(signedConfig));

      const { init } = lastRequest();
      const headers = Object.fromEntries(init.headers.entries());
      expect(signingSecrets.getOrCreateCurrent).toHaveBeenCalledWith('organization-1');
      const bodyHash = createHash('sha256')
        .update(init.body as string)
        .digest('hex');
      expect(headers['webhook-id']).toBe(`onboarding-1:collect_customer:${bodyHash}`);
      expect(() => new Webhook(SIGNING_SECRET).verify(init.body as string, headers)).not.toThrow();
      expect(() => new Webhook(OTHER_SECRET).verify(init.body as string, headers)).toThrow();
      expect(() =>
        new Webhook(SIGNING_SECRET).verify(`${init.body as string} `, headers),
      ).toThrow();
    });

    it('keeps the webhook id for the same body and changes it for another', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));
      const connector = createConnector();
      const webhookId = async (onboardingId: unknown): Promise<string | null> => {
        await connector.execute(
          createInput({
            request: { ...signedConfig.request, body: { onboardingId } },
          }),
        );

        return lastRequest().init.headers.get('webhook-id');
      };

      const first = await webhookId('first');

      expect(await webhookId('first')).toBe(first);
      expect(await webhookId('second')).not.toBe(first);
    });

    it('sends no signature headers and reads no secret when sign is not set', async () => {
      fetchSpy.mockResolvedValue(jsonResponse(200));
      const { signer, signingSecrets } = createSigner();

      await createConnector(SECRETS, signer).execute(createInput(fullConfig));

      const { init } = lastRequest();
      expect(signingSecrets.getOrCreateCurrent).not.toHaveBeenCalled();
      expect(init.headers.has('webhook-id')).toBe(false);
      expect(init.headers.has('webhook-timestamp')).toBe(false);
      expect(init.headers.has('webhook-signature')).toBe(false);
    });

    it('makes no request and keeps the cause out of the error when signing fails', async () => {
      const { signer, signingSecrets } = createSigner();
      signingSecrets.getOrCreateCurrent.mockRejectedValue(new Error('signing store down'));
      fetchSpy.mockClear();

      const failure = await createConnector(SECRETS, signer)
        .execute(createInput(signedConfig))
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(HttpConnectorRequestFailedError);
      expect((failure as Error).message).toContain('request could not be signed');
      expect((failure as Error).message).not.toContain('signing store down');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
