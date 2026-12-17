import {
  applyDecorators,
  createParamDecorator,
  UseGuards,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiSecurity } from '@nestjs/swagger';
import { ApiErrorResponses } from '../openapi/api-error-responses.decorator';
import { CONSUMER_API_KEY_AUTH } from '../openapi/openapi.constants';
import type { ConsumerApiKey } from './consumer-api-key-verifier.port';
import { ConsumerApiKeyGuard, type ConsumerAuthenticatedRequest } from './consumer-api-key.guard';
import { ApiKeyRequiredException } from './errors/api-key-required.exception';
import { AuthUnavailableException } from './errors/auth-unavailable.exception';

/**
 * Marks a handler as a consumer route of the onboarding flow: guards it with
 * `ConsumerApiKeyGuard` and documents the guard's contract in the same decorator, so the OpenAPI
 * document can neither claim a route is open when it is not nor stay silent about one that is.
 * Applied per route rather than per controller because `OnboardingsController` mixes audiences:
 * the consumer flow takes the organization's API key, the admin reads an operator session.
 */
export function ConsumerRoute(): MethodDecorator {
  return applyDecorators(
    UseGuards(ConsumerApiKeyGuard),
    ApiSecurity(CONSUMER_API_KEY_AUTH),
    ApiErrorResponses(ApiKeyRequiredException, AuthUnavailableException),
  );
}

/**
 * The organization of the verified API key, or `null` when the guard let the call through with
 * `ADMIN_AUTH_ENABLED=false`. Only meaningful on a handler marked `@ConsumerRoute()`.
 */
export const ConsumerOrganization = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | null =>
    context.switchToHttp().getRequest<ConsumerAuthenticatedRequest>().consumerApiKey
      ?.organizationId ?? null,
);

/**
 * The verified API key, or `null` when the guard let the call through with `ADMIN_AUTH_ENABLED=false`.
 * Only meaningful on a handler marked `@ConsumerRoute()`.
 */
export const ConsumerKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ConsumerApiKey | null =>
    context.switchToHttp().getRequest<ConsumerAuthenticatedRequest>().consumerApiKey ?? null,
);
