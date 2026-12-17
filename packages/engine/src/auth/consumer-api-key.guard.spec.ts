import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ConsumerApiKeyGuard, type ConsumerAuthenticatedRequest } from './consumer-api-key.guard';
import type { ConsumerApiKey } from './consumer-api-key-verifier.port';
import { ApiKeyRequiredException } from './errors/api-key-required.exception';
import { AuthUnavailableException } from './errors/auth-unavailable.exception';

const KEY = 'osk_super-secret-value';
const CONSUMER: ConsumerApiKey = { keyId: 'key-1', organizationId: 'org-1', name: 'Back end' };

function createSut({
  enabled = true,
  hasVerifier = true,
  header = KEY as string | string[] | null,
  consumer = CONSUMER as ConsumerApiKey | null,
  verifyError,
}: {
  enabled?: boolean;
  hasVerifier?: boolean;
  header?: string | string[] | null;
  consumer?: ConsumerApiKey | null;
  verifyError?: Error;
} = {}) {
  const verifier = {
    verify: verifyError
      ? jest.fn().mockRejectedValue(verifyError)
      : jest.fn().mockResolvedValue(consumer),
  };
  const configService = { get: jest.fn().mockReturnValue(enabled) } as unknown as ConfigService;
  const request = {
    headers: header === null ? {} : { 'x-api-key': header },
  } as unknown as ConsumerAuthenticatedRequest;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const sut = new ConsumerApiKeyGuard(configService, hasVerifier ? verifier : null);

  return { sut, verifier, request, context };
}

describe('ConsumerApiKeyGuard', () => {
  it('lets a call through with no key when ADMIN_AUTH_ENABLED is off', async () => {
    const { sut, verifier, request, context } = createSut({ enabled: false, header: null });

    await expect(sut.canActivate(context)).resolves.toBe(true);

    expect(verifier.verify).not.toHaveBeenCalled();
    expect(request.consumerApiKey).toBeUndefined();
  });

  it('lets a call through when there is no verifier', async () => {
    const { sut, request, context } = createSut({ hasVerifier: false, header: null });

    await expect(sut.canActivate(context)).resolves.toBe(true);

    expect(request.consumerApiKey).toBeUndefined();
  });

  it.each([
    ['missing', null],
    ['empty', ''],
    ['blank', '   '],
    ['repeated', [KEY, KEY]],
  ])('refuses a %s key with API_KEY_REQUIRED without asking the verifier', async (_, header) => {
    const { sut, verifier, context } = createSut({ header });

    await expect(sut.canActivate(context)).rejects.toBeInstanceOf(ApiKeyRequiredException);

    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('refuses a key that does not verify with API_KEY_REQUIRED', async () => {
    const { sut, verifier, request, context } = createSut({ consumer: null });

    await expect(sut.canActivate(context)).rejects.toBeInstanceOf(ApiKeyRequiredException);

    expect(verifier.verify).toHaveBeenCalledWith(KEY);
    expect(request.consumerApiKey).toBeUndefined();
  });

  it('answers 503 AUTH_UNAVAILABLE when the verifier throws', async () => {
    const { sut, context } = createSut({ verifyError: new Error('connection lost') });

    await expect(sut.canActivate(context)).rejects.toBeInstanceOf(AuthUnavailableException);
  });

  it('attaches the key and organization of a verified key to the request', async () => {
    const { sut, request, context } = createSut();

    await expect(sut.canActivate(context)).resolves.toBe(true);

    expect(request.consumerApiKey).toEqual(CONSUMER);
  });

  it('never puts the key value in a refusal message', async () => {
    const refusals = [
      createSut({ consumer: null }),
      createSut({ verifyError: new Error('boom') }),
    ].map(({ sut, context }) => sut.canActivate(context).catch((error: unknown) => error));

    for (const error of await Promise.all(refusals)) {
      expect(
        JSON.stringify((error as Error & { getResponse(): unknown }).getResponse()),
      ).not.toContain(KEY);
      expect((error as Error).message).not.toContain(KEY);
    }
  });
});
