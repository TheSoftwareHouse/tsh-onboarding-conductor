import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { OrganizationSettingsResponseDto } from './dto/organization-settings.response.dto';
import { UpdateOrganizationSettingsRequestDto } from './dto/update-organization-settings.request.dto';
import { InvalidNotificationAddressException } from './errors/invalid-notification-address.exception';
import { OrganizationSettingsService } from './organization-settings.service';

/** Admin surface for the organization's settings. Acts on the default organization (ADR 0065). */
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
      'An organization that has never had a setting written reads as `localRecord: full` and ' +
      '`generalNotificationUrl: null`.',
  })
  @ApiOkResponse({
    type: OrganizationSettingsResponseDto,
    description: "The organization's current settings.",
  })
  async get(): Promise<OrganizationSettingsResponseDto> {
    return this.organizationSettingsService.getSettings();
  }

  @Patch()
  @AdminRoute({ resource: 'settings', action: 'write' })
  @ApiOperation({
    operationId: 'updateOrganizationSettings',
    summary: "Change the organization's settings",
    description:
      'Send `localRecord` (`full` or `essentials`), `generalNotificationUrl` (a URL, or `null` ' +
      'to clear it), or both; at least one is required, and a setting left out stays as it is. ' +
      'Setting the value the organization already holds changes nothing and writes no audit ' +
      'row. Each setting that changes is audited as its own `organization.settings_changed` row.',
  })
  @ApiOkResponse({
    type: OrganizationSettingsResponseDto,
    description: 'The stored settings after the change.',
  })
  @ApiErrorResponses(VALIDATION_ERROR, InvalidNotificationAddressException)
  async update(
    @Body() dto: UpdateOrganizationSettingsRequestDto,
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<OrganizationSettingsResponseDto> {
    return this.organizationSettingsService.updateSettings(
      { localRecord: dto.localRecord, generalNotificationUrl: dto.generalNotificationUrl },
      resolveOperatorId(request.adminSession),
    );
  }
}
