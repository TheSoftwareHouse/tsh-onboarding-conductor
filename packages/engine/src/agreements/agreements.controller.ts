import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { AdminOrganization } from '../auth/admin-organization.decorator';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { PaginationQueryDto, toPaginatedMeta } from '../pagination';
import { AgreementsService } from './agreements.service';
import {
  ListAgreementFamiliesResponseDto,
  toAgreementFamilyResponse,
} from './dto/agreement-family.response.dto';
import {
  ListAgreementWorkflowsResponseDto,
  toAgreementWorkflowResponse,
} from './dto/agreement-workflow.response.dto';
import {
  ListAgreementVersionsResponseDto,
  PublishAgreementResponseDto,
  toAgreementVersionResponse,
  toPublishAgreementResponse,
} from './dto/agreement.response.dto';
import {
  AgreementFamilyParamsDto,
  ListAgreementFamiliesQueryDto,
} from './dto/list-agreement-families.query.dto';
import { PublishAgreementRequestDto } from './dto/publish-agreement.request.dto';
import { AgreementFamilyNotFoundException } from './errors/agreement-family-not-found.exception';
import { AgreementTypeMismatchException } from './errors/agreement-type-mismatch.exception';
import { AgreementVersionConflictException } from './errors/agreement-version-conflict.exception';
import { AgreementVersionMismatchException } from './errors/agreement-version-mismatch.exception';

const KEY_PARAM = {
  name: 'key',
  description: 'The agreement family key.',
  example: 'eu-b2c-terms',
};

/** Admin surface for agreement families: publishing, their versions and the workflows that declare them. */
@ApiTags(API_TAGS.adminAgreements.name)
@Controller('v1/admin/agreements')
export class AgreementsController {
  constructor(private readonly agreementsService: AgreementsService) {}

  @Post()
  @AdminRoute({ resource: 'agreement', action: 'write' })
  @ApiOperation({
    operationId: 'publishAgreement',
    summary: 'Publish the next version of an agreement family',
    description:
      'Derives the next version of the family `key` names, `1` for a family nobody has published ' +
      'yet. A publish touches no onboarding: customers who accepted an earlier version are not ' +
      'linked or notified. `type` belongs to the family, so a publish under an existing key with ' +
      'a different type is refused. `expectedVersion` guards the number: the publish is refused when ' +
      'it would not produce that version. There is no content and no name: a version is identity and ' +
      'number only.',
  })
  @ApiCreatedResponse({
    type: PublishAgreementResponseDto,
    description: 'The published version.',
  })
  @ApiErrorResponses(
    VALIDATION_ERROR,
    AgreementTypeMismatchException,
    AgreementVersionConflictException,
    AgreementVersionMismatchException,
  )
  async publish(
    @Body() dto: PublishAgreementRequestDto,
    @Req() request: AdminAuthenticatedRequest,
    @AdminOrganization() organizationId: string,
  ): Promise<PublishAgreementResponseDto> {
    const published = await this.agreementsService.publish(
      organizationId,
      dto.key,
      dto.type,
      resolveOperatorId(request.adminSession),
      dto.expectedVersion,
    );

    return toPublishAgreementResponse(published);
  }

  @Get()
  @AdminRoute({ resource: 'agreement', action: 'read' })
  @ApiOperation({
    operationId: 'listAgreementFamilies',
    summary: 'List agreement families',
    description:
      'One page of agreement families ordered by key, each with its current version, how many ' +
      'versions it has, how many workflows declare it and when it was last published.',
  })
  @ApiOkResponse({ type: ListAgreementFamiliesResponseDto, description: 'One page of families.' })
  @ApiErrorResponses(VALIDATION_ERROR)
  async listFamilies(
    @Query() query: ListAgreementFamiliesQueryDto,
    @AdminOrganization() organizationId: string,
  ): Promise<ListAgreementFamiliesResponseDto> {
    const result = await this.agreementsService.listFamilies(organizationId, query);

    return {
      items: result.items.map(toAgreementFamilyResponse),
      meta: toPaginatedMeta(result),
    };
  }

  @Get(':key/versions')
  @AdminRoute({ resource: 'agreement', action: 'read' })
  @ApiOperation({
    operationId: 'listAgreementVersions',
    summary: "List an agreement family's versions",
    description:
      "One page of the family's published versions, newest first; the current one is marked.",
  })
  @ApiParam(KEY_PARAM)
  @ApiOkResponse({ type: ListAgreementVersionsResponseDto, description: 'One page of versions.' })
  @ApiErrorResponses(VALIDATION_ERROR, AgreementFamilyNotFoundException)
  async listVersions(
    @Param() { key }: AgreementFamilyParamsDto,
    @Query() query: PaginationQueryDto,
    @AdminOrganization() organizationId: string,
  ): Promise<ListAgreementVersionsResponseDto> {
    const result = await this.agreementsService.listVersions(organizationId, key, query);

    return {
      items: result.items.map(({ agreement, current }) =>
        toAgreementVersionResponse(agreement, current),
      ),
      meta: toPaginatedMeta(result),
    };
  }

  @Get(':key/workflows')
  @AdminRoute({ resource: 'agreement', action: 'read' }, { resource: 'workflow', action: 'read' })
  @ApiOperation({
    operationId: 'listAgreementWorkflows',
    summary: 'List the workflows that declare an agreement',
    description:
      'One page of the workflows, ordered by id, with a non-retired revision (drafts included) ' +
      'whose `agreements` declares the key, and which revisions and steps do. Needs `workflow:read` ' +
      'as well as `agreement:read`, because it returns workflow data.',
  })
  @ApiParam(KEY_PARAM)
  @ApiOkResponse({ type: ListAgreementWorkflowsResponseDto, description: 'One page of workflows.' })
  @ApiErrorResponses(VALIDATION_ERROR, AgreementFamilyNotFoundException)
  async listWorkflows(
    @Param() { key }: AgreementFamilyParamsDto,
    @Query() query: PaginationQueryDto,
    @AdminOrganization() organizationId: string,
  ): Promise<ListAgreementWorkflowsResponseDto> {
    const result = await this.agreementsService.listWorkflows(organizationId, key, query);

    return {
      items: result.items.map(toAgreementWorkflowResponse),
      meta: toPaginatedMeta(result),
    };
  }
}
