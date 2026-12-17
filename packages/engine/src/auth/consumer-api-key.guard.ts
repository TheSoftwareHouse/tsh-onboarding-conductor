import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import {
  CONSUMER_API_KEY_HEADER,
  CONSUMER_API_KEY_VERIFIER,
  type ConsumerApiKey,
  type ConsumerApiKeyVerifierPort,
} from './consumer-api-key-verifier.port';
import { ApiKeyRequiredException } from './errors/api-key-required.exception';
import { AuthUnavailableException } from './errors/auth-unavailable.exception';

/**
 * An Express request as a consumer controller sees it: the one property this guard adds once a
 * key verifies. Absent when `ADMIN_AUTH_ENABLED=false`, because the guard checks no key then.
 */
export type ConsumerAuthenticatedRequest = Request & { consumerApiKey?: ConsumerApiKey };

/**
 * Protects the consumer routes of the onboarding flow with the organization's API key. Decision
 * order:
 *
 * 1. `ADMIN_AUTH_ENABLED` off, or no verifier: let the request through with no consumer attached,
 *    exactly as `AdminSessionGuard` does. Production refuses that setting at boot, so production
 *    always checks keys.
 * 2. The `x-api-key` header missing, blank or repeated: 401 `API_KEY_REQUIRED`.
 * 3. A key that does not verify: 401 `API_KEY_REQUIRED`, the same answer for an unknown, revoked
 *    or disabled key so a caller cannot probe which keys exist.
 * 4. The verifier failing unexpectedly: 503 `AUTH_UNAVAILABLE`.
 *
 * The key value is never logged and never put in an error message.
 */
@Injectable()
export class ConsumerApiKeyGuard implements CanActivate {
  constructor(
    private readonly configService: ConfigService,
    @Inject(CONSUMER_API_KEY_VERIFIER)
    private readonly verifier: ConsumerApiKeyVerifierPort | null,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.configService.get<boolean>('ADMIN_AUTH_ENABLED') !== true || !this.verifier) {
      return true;
    }

    const request = context.switchToHttp().getRequest<ConsumerAuthenticatedRequest>();
    const key = request.headers[CONSUMER_API_KEY_HEADER];

    // Node joins a repeated `x-api-key` into one comma-separated string, which never verifies; an
    // array is refused here too, so a repeated header is never resolved to one of its values.
    if (typeof key !== 'string' || key.trim() === '') {
      throw new ApiKeyRequiredException();
    }

    const consumer = await this.verify(this.verifier, key);

    if (!consumer) {
      throw new ApiKeyRequiredException();
    }

    request.consumerApiKey = consumer;

    return true;
  }

  private async verify(
    verifier: ConsumerApiKeyVerifierPort,
    key: string,
  ): Promise<ConsumerApiKey | null> {
    try {
      return await verifier.verify(key);
    } catch {
      // Nothing is known about the caller, so this is an engine-side fault, not a bad credential.
      throw new AuthUnavailableException();
    }
  }
}
