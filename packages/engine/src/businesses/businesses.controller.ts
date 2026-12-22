import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AdminOrganization } from '../auth/admin-organization.decorator';
import { AdminRoute } from '../auth/admin-route.decorator';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { toPaginatedMeta } from '../pagination';
import { BusinessesService } from './businesses.service';
import { BusinessIdParamsDto } from './dto/business-id.params.dto';
import { ListBusinessesResponseDto } from './dto/business-list.response.dto';
import {
  ListBusinessOnboardingsResponseDto,
  toBusinessOnboardingResponse,
} from './dto/business-onboarding.response.dto';
import { BusinessResponseDto, toBusinessResponse } from './dto/business.response.dto';
import { ListBusinessesQueryDto } from './dto/list-businesses.query.dto';
import { BusinessNotFoundException } from './errors/business-not-found.exception';

/**
 * Admin read surface for the organization's businesses. A business is created by an onboarding's
 * create-business step, never through this API (ADR 0067).
 */
@ApiTags(API_TAGS.adminBusinesses.name)
@Controller('v1/admin/businesses')
export class BusinessesController {
  constructor(private readonly businessesService: BusinessesService) {}

  @Get()
  @AdminRoute({ resource: 'business', action: 'read' })
  @ApiOperation({
    operationId: 'listBusinesses',
    summary: 'List businesses',
    description:
      "One page of the organization's businesses, newest first. With `externalId`, the page " +
      'holds the business holding that external ID, or nothing.',
  })
  @ApiOkResponse({ type: ListBusinessesResponseDto, description: 'One page of businesses.' })
  @ApiErrorResponses(VALIDATION_ERROR)
  async list(
    @AdminOrganization() organizationId: string,
    @Query() query: ListBusinessesQueryDto,
  ): Promise<ListBusinessesResponseDto> {
    const result = await this.businessesService.list(organizationId, query);

    return { items: result.items.map(toBusinessResponse), meta: toPaginatedMeta(result) };
  }

  @Get(':id')
  @AdminRoute({ resource: 'business', action: 'read' })
  @ApiOperation({
    operationId: 'getBusiness',
    summary: 'Read one business',
    description:
      "The business with its external ID. An unknown id and another organization's id answer " +
      'the same `404`.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The business id.' })
  @ApiOkResponse({ type: BusinessResponseDto, description: 'The business.' })
  @ApiErrorResponses(VALIDATION_ERROR, BusinessNotFoundException)
  async get(
    @AdminOrganization() organizationId: string,
    @Param() { id }: BusinessIdParamsDto,
  ): Promise<BusinessResponseDto> {
    return toBusinessResponse(await this.businessesService.get(organizationId, id));
  }

  @Get(':id/onboardings')
  @AdminRoute({ resource: 'business', action: 'read' })
  @ApiOperation({
    operationId: 'listBusinessOnboardings',
    summary: "List a business's onboardings",
    description:
      'Every onboarding run for the business, newest first, with its workflow, version and ' +
      "status. Not paginated. An unknown id and another organization's id answer the same `404`.",
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The business id.' })
  @ApiOkResponse({
    type: ListBusinessOnboardingsResponseDto,
    description: "The business's onboardings.",
  })
  @ApiErrorResponses(VALIDATION_ERROR, BusinessNotFoundException)
  async listOnboardings(
    @AdminOrganization() organizationId: string,
    @Param() { id }: BusinessIdParamsDto,
  ): Promise<ListBusinessOnboardingsResponseDto> {
    const rows = await this.businessesService.listOnboardings(organizationId, id);

    return { items: rows.map(toBusinessOnboardingResponse) };
  }
}
