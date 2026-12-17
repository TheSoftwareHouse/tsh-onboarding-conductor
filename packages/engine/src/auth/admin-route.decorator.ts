import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { ApiCookieAuth } from '@nestjs/swagger';
import { ApiErrorResponses } from '../openapi/api-error-responses.decorator';
import { ADMIN_SESSION_AUTH } from '../openapi/openapi.constants';
import {
  ADMIN_PERMISSION_METADATA,
  ADMIN_ANY_ROLE_METADATA,
  AdminSessionGuard,
} from './admin-session.guard';
import type { AdminPermission } from './domain/admin-permissions';
import { AdminOriginRefusedException } from './errors/admin-origin-refused.exception';
import { AdminPasswordChangeRequiredException } from './errors/admin-password-change-required.exception';
import { AdminPermissionMissingException } from './errors/admin-permission-missing.exception';
import { AdminSessionRequiredException } from './errors/admin-session-required.exception';
import { AuthUnavailableException } from './errors/auth-unavailable.exception';

/**
 * Marks a handler as part of the admin surface: guards it with `AdminSessionGuard`, records the
 * permissions the guard checks (all of them are required), and documents the guard's contract in the same decorator, so the
 * OpenAPI document can neither claim a route is protected when it is not nor stay silent about one
 * that is. Applied per route rather than per controller because `OnboardingsController` mixes the
 * public flow with admin reads.
 */
export function AdminRoute(
  ...permissions: [AdminPermission, ...AdminPermission[]]
): MethodDecorator {
  return applyDecorators(
    SetMetadata(ADMIN_PERMISSION_METADATA, permissions),
    UseGuards(AdminSessionGuard),
    ApiCookieAuth(ADMIN_SESSION_AUTH),
    ApiErrorResponses(
      AdminSessionRequiredException,
      AdminOriginRefusedException,
      AdminPermissionMissingException,
      AdminPasswordChangeRequiredException,
      AuthUnavailableException,
    ),
  );
}

/**
 * Marks a handler that needs only a valid operator session, whatever the operator's role, and that
 * an operator who must still change their password may call too (ADR 0076).
 */
export function AnyRoleAdminRoute(): MethodDecorator {
  return applyDecorators(
    SetMetadata(ADMIN_ANY_ROLE_METADATA, true),
    UseGuards(AdminSessionGuard),
    ApiCookieAuth(ADMIN_SESSION_AUTH),
    ApiErrorResponses(
      AdminSessionRequiredException,
      AdminOriginRefusedException,
      AuthUnavailableException,
    ),
  );
}
