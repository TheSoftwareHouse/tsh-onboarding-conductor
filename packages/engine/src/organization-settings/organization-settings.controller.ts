import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminOrganization } from '../auth/admin-organization.decorator';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { OrganizationSettingsResponseDto } from './dto/organization-settings.response.dto';
import { UpdateOrganizationSettingsRequestDto } from './dto/update-organization-settings.request.dto';
import { OrganizationSettingsService } from './organization-settings.service';

/** Admin surface for the organization's settings. Acts on the current organization (ADR 0065). */
@ApiTags(API_TAGS.adminOrganizationSettings.name)
@Controller('v1/admin/organization/settings')
export class OrganizationSettingsController {
  constructor(private readonly organizationSettingsService: OrganizationSettingsService) {}

  @Get()
  @AdminRoute({ resource: 'settings', action: 'read' })
  @ApiOperation({
    operationId: 'getOrganizationSettings',
    summary: "Read the organization's settings",
    description:
      'An organization that has never had a setting written reads as `localRecord: full`.',
  })
  @ApiOkResponse({
    type: OrganizationSettingsResponseDto,
    description: "The organization's current settings.",
  })
  async get(@AdminOrganization() organizationId: string): Promise<OrganizationSettingsResponseDto> {
    return this.organizationSettingsService.getSettings(organizationId);
  }

  @Patch()
  @AdminRoute({ resource: 'settings', action: 'write' })
  @ApiOperation({
    operationId: 'updateOrganizationSettings',
    summary: "Change the organization's settings",
    description:
      '`localRecord` is required and must be `full` or `essentials`. Setting the value the ' +
      'organization already holds changes nothing and writes no audit row. A change is audited ' +
      'as `organization.settings_changed`.',
  })
  @ApiOkResponse({
    type: OrganizationSettingsResponseDto,
    description: 'The stored settings after the change.',
  })
  @ApiErrorResponses(VALIDATION_ERROR)
  async update(
    @AdminOrganization() organizationId: string,
    @Body() dto: UpdateOrganizationSettingsRequestDto,
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<OrganizationSettingsResponseDto> {
    return this.organizationSettingsService.updateSettings(
      organizationId,
      { localRecord: dto.localRecord },
      resolveOperatorId(request.adminSession),
    );
  }
}
