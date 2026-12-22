import type { HttpConnectorSecrets } from '../../../../config/http-connector-secrets.config';
import { HttpConnectorConfigInvalidError } from '../../../errors/http-connector-config-invalid.error';
import { parseHttpConnectorConfig, type HttpConnectorDeclaration } from './http-request-config';

const secrets: HttpConnectorSecrets = {
  kycProvider: { baseUrl: 'https://api.example.com', token: 'secret-token' },
};

const createDeclaration = (config: Record<string, unknown>): HttpConnectorDeclaration => ({
  context: 'connector kyc_provider',
  config,
  fieldMapping: { customerEmail: 'email', customerAge: 'age' },
});

const parse = (config: Record<string, unknown>) =>
  parseHttpConnectorConfig(createDeclaration(config), secrets);

describe('parseHttpConnectorConfig', () => {
  it('parses a full configuration', () => {
    const config = parse({
      request: {
        method: 'POST',
        url: '{{secrets.kycProvider.baseUrl}}/v1/customers',
        headers: { Authorization: 'Bearer {{secrets.kycProvider.token}}' },
        query: { locale: 'en', onboarding: '{{execution.onboardingId}}' },
        body: { email: '{{payload.customerEmail}}', age: '{{payload.customerAge}}' },
        timeoutMs: 2500,
        sign: true,
      },
      response: { errorsPath: 'data.fieldErrors', errorStatuses: [401, 403] },
    });

    expect(config).toEqual({
      request: {
        method: 'POST',
        url: '{{secrets.kycProvider.baseUrl}}/v1/customers',
        headers: { Authorization: 'Bearer {{secrets.kycProvider.token}}' },
        query: { locale: 'en', onboarding: '{{execution.onboardingId}}' },
        body: { email: '{{payload.customerEmail}}', age: '{{payload.customerAge}}' },
        timeoutMs: 2500,
        sign: true,
      },
      response: { errorsPath: 'data.fieldErrors', errorStatuses: [401, 403] },
    });
  });

  it('validates a url whose path holds an execution value', () => {
    expect(() =>
      parse({
        request: {
          method: 'GET',
          url: '{{secrets.kycProvider.baseUrl}}/customers/{{execution.customerExternalId}}',
        },
      }),
    ).not.toThrow();
  });

  it('applies defaults for the optional sections', () => {
    const config = parse({
      request: { method: 'GET', url: 'https://api.example.com/v1/status' },
    });

    expect(config.request.headers).toEqual({});
    expect(config.request.query).toEqual({});
    expect(config.request.body).toBeUndefined();
    expect(config.request.timeoutMs).toBeUndefined();
    expect(config.request.sign).toBe(false);
    expect(config.response).toEqual({ errorsPath: 'errors', errorStatuses: [] });
  });

  it('rejects unknown config sections and request keys', () => {
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com' }, retries: 3 }),
    ).toThrow('unknown config section(s): retries');
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', followRedirects: true } }),
    ).toThrow('unknown request key(s): followRedirects');
  });

  it('rejects a missing or malformed request section', () => {
    expect(() => parse({})).toThrow('request must be an object');
    expect(() => parse({ request: [] })).toThrow('request must be an object');
  });

  it('rejects an unsupported method', () => {
    expect(() => parse({ request: { method: 'get', url: 'https://a.example.com' } })).toThrow(
      'request.method must be one of GET, POST, PUT, PATCH, DELETE',
    );
    expect(() => parse({ request: { method: 'TRACE', url: 'https://a.example.com' } })).toThrow(
      'request.method must be one of',
    );
    expect(() => parse({ request: { url: 'https://a.example.com' } })).toThrow(
      'request.method must be one of',
    );
  });

  it('rejects a missing or blank url', () => {
    expect(() => parse({ request: { method: 'GET' } })).toThrow(
      'request.url must be a non-empty string',
    );
    expect(() => parse({ request: { method: 'GET', url: '   ' } })).toThrow(
      'request.url must be a non-empty string',
    );
  });

  it('rejects a url that does not resolve to an absolute http(s) URL', () => {
    expect(() => parse({ request: { method: 'GET', url: '/v1/customers' } })).toThrow(
      'request.url must resolve to an absolute URL',
    );
    expect(() => parse({ request: { method: 'GET', url: 'ftp://files.example.com' } })).toThrow(
      'request.url must use the http or https protocol',
    );
  });

  it('accepts a url whose host comes from a secret', () => {
    expect(() =>
      parse({ request: { method: 'GET', url: '{{secrets.kycProvider.baseUrl}}/v1/customers' } }),
    ).not.toThrow();
  });

  it('rejects a body on a bodyless method', () => {
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', body: { a: 1 } } }),
    ).toThrow('request.body is not allowed for method GET');
    expect(() =>
      parse({ request: { method: 'DELETE', url: 'https://a.example.com', body: {} } }),
    ).toThrow('request.body is not allowed for method DELETE');
  });

  it('rejects a non-boolean sign', () => {
    expect(() =>
      parse({ request: { method: 'POST', url: 'https://a.example.com', sign: 'yes' } }),
    ).toThrow('request.sign must be a boolean');
  });

  it('rejects sign on a bodyless method', () => {
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', sign: true } }),
    ).toThrow('request.sign is not allowed for method GET');
    expect(() =>
      parse({ request: { method: 'DELETE', url: 'https://a.example.com', sign: true } }),
    ).toThrow('request.sign is not allowed for method DELETE');
  });

  it('rejects a declared signature header, in any case, on a signed request', () => {
    expect(() =>
      parse({
        request: {
          method: 'POST',
          url: 'https://a.example.com',
          headers: { 'Webhook-Signature': 'v1,forged', 'webhook-id': 'mine' },
          sign: true,
        },
      }),
    ).toThrow(
      'request.headers must not set webhook-id, webhook-signature when request.sign is true',
    );
  });

  it('leaves the signature headers to the author on an unsigned request', () => {
    expect(() =>
      parse({
        request: {
          method: 'POST',
          url: 'https://a.example.com',
          headers: { 'webhook-id': 'mine' },
        },
      }),
    ).not.toThrow();
  });

  it('rejects non-string header and query values', () => {
    expect(() =>
      parse({
        request: { method: 'GET', url: 'https://a.example.com', headers: { 'X-Tries': 3 } },
      }),
    ).toThrow('request.headers.X-Tries must be a string');
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', query: { page: 1 } } }),
    ).toThrow('request.query.page must be a string');
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', headers: [] } }),
    ).toThrow('request.headers must be an object');
  });

  it('rejects an out-of-range or non-integer timeout', () => {
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', timeoutMs: 50 } }),
    ).toThrow('request.timeoutMs must be between 100 and 30000');
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', timeoutMs: 30001 } }),
    ).toThrow('request.timeoutMs must be between 100 and 30000');
    expect(() =>
      parse({ request: { method: 'GET', url: 'https://a.example.com', timeoutMs: 1.5 } }),
    ).toThrow('request.timeoutMs must be an integer');
  });

  it('rejects an invalid response section', () => {
    expect(() =>
      parse({
        request: { method: 'GET', url: 'https://a.example.com' },
        response: { errorsPath: '' },
      }),
    ).toThrow('response.errorsPath must be a non-empty string');
    expect(() =>
      parse({
        request: { method: 'GET', url: 'https://a.example.com' },
        response: { errorStatuses: [500] },
      }),
    ).toThrow('response.errorStatuses must contain 4xx status codes only');
    expect(() =>
      parse({
        request: { method: 'GET', url: 'https://a.example.com' },
        response: { errorStatuses: 401 },
      }),
    ).toThrow('response.errorStatuses must be an array');
  });

  it('rejects a payload placeholder that is missing from fieldMapping', () => {
    expect(() =>
      parse({
        request: {
          method: 'POST',
          url: 'https://a.example.com',
          body: { name: '{{payload.customerName}}' },
        },
      }),
    ).toThrow('references a payload key that is missing from fieldMapping');
  });

  it('rejects a secret placeholder that is missing from HTTP_CONNECTOR_SECRETS', () => {
    expect(() =>
      parse({
        request: {
          method: 'GET',
          url: 'https://a.example.com',
          headers: { Authorization: 'Bearer {{secrets.kycProvider.apiKey}}' },
        },
      }),
    ).toThrow('references a secret that is missing from HTTP_CONNECTOR_SECRETS');
    expect(() =>
      parse({
        request: {
          method: 'GET',
          url: 'https://a.example.com',
          headers: { Authorization: 'Bearer {{secrets.otherProvider.token}}' },
        },
      }),
    ).toThrow('references a secret that is missing from HTTP_CONNECTOR_SECRETS');
  });

  it('rejects unknown placeholder namespaces and malformed placeholders', () => {
    expect(() =>
      parse({
        request: { method: 'POST', url: 'https://a.example.com', body: { a: '{{context.email}}' } },
      }),
    ).toThrow('Unknown placeholder namespace "context"');
    expect(() =>
      parse({
        request: { method: 'POST', url: 'https://a.example.com', body: { a: '{{payload}}' } },
      }),
    ).toThrow('Malformed placeholder');
  });

  it('reports failures as HttpConnectorConfigInvalidError carrying the declaration context', () => {
    expect(() => parse({})).toThrow(HttpConnectorConfigInvalidError);
    expect(() => parse({})).toThrow(
      'Invalid http_request connector config (connector kyc_provider): request must be an object',
    );
  });
});
