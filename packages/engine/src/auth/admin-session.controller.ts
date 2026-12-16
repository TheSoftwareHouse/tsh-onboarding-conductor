import { Controller, Get, Inject, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { API_TAGS } from '../openapi/openapi.constants';
import { AnyRoleAdminRoute } from './admin-route.decorator';
import {
  ADMIN_SESSION_VERIFIER,
  AdminSessionVerifierUnavailableError,
  type AdminSessionVerifierPort,
} from './admin-session-verifier.port';
import type { AdminAuthenticatedRequest } from './admin-session.guard';
import { AdminSessionDto } from './dto/admin-session.dto';
import {
  ADMIN_PERMISSION_STATEMENTS,
  SUPERADMIN_ROLE,
  hasSuperadminRole,
  listPermissions,
  type OrganizationRole,
  type StatementMap,
} from './domain/admin-permissions';
import { AuthUnavailableException } from './errors/auth-unavailable.exception';

/** Statements per organization role, as better-auth enforces them; `null` while admin auth is off. */
export const ORGANIZATION_ROLE_STATEMENTS = Symbol('ORGANIZATION_ROLE_STATEMENTS');

@ApiTags(API_TAGS.adminSession.name)
@Controller('v1/admin/session')
export class AdminSessionController {
  constructor(
    @Inject(ADMIN_SESSION_VERIFIER) private readonly verifier: AdminSessionVerifierPort | null,
    @Inject(ORGANIZATION_ROLE_STATEMENTS)
    private readonly roleStatements: Record<OrganizationRole, StatementMap> | null,
  ) {}

  @Get()
  @AnyRoleAdminRoute()
  @ApiOperation({
    operationId: 'getAdminSession',
    summary: "Read the signed-in operator's permissions",
    description:
      "The caller's own identity, active organization and the permissions that organization's " +
      'role holds, so a client can hide what would answer 403. It takes no user id and applies ' +
      'no superadmin rule.',
  })
  @ApiOkResponse({ type: AdminSessionDto, description: "The operator's identity and permissions." })
  async get(@Req() request: AdminAuthenticatedRequest): Promise<AdminSessionDto> {
    const session = request.adminSession;

    if (!this.verifier || !this.roleStatements || !session) {
      return {
        userId: null,
        email: null,
        platformRole: null,
        organizationId: null,
        organizationRole: null,
        permissions: listPermissions(ADMIN_PERMISSION_STATEMENTS),
        passwordChangeRequired: false,
      };
    }

    const organizationRole = session.activeOrganizationId
      ? await this.resolveRole(this.verifier, request)
      : null;

    return {
      userId: session.userId,
      email: session.email,
      platformRole: hasSuperadminRole(session.platformRole) ? SUPERADMIN_ROLE : null,
      organizationId: session.activeOrganizationId,
      organizationRole,
      permissions: organizationRole ? listPermissions(this.roleStatements[organizationRole]) : [],
      passwordChangeRequired: session.passwordChangeRequired,
    };
  }

  private async resolveRole(
    verifier: AdminSessionVerifierPort,
    request: AdminAuthenticatedRequest,
  ): Promise<OrganizationRole | null> {
    try {
      return await verifier.resolveOrganizationRole(request.headers);
    } catch (error) {
      if (error instanceof AdminSessionVerifierUnavailableError) {
        throw new AuthUnavailableException();
      }

      throw error;
    }
  }
}
