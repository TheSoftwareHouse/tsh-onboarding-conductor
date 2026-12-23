import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { PaginationQueryDto, toPaginatedMeta } from '../pagination';
import { ListUndeliveredNotificationsResponseDto } from './dto/list-undelivered-notifications.response.dto';
import { NotificationEventIdParamsDto } from './dto/notification-event-id.params.dto';
import { NotificationResendAllResponseDto } from './dto/notification-resend-all.response.dto';
import {
  NotificationResendResponseDto,
  toNotificationResendResponse,
} from './dto/notification-resend.response.dto';
import { toUndeliveredNotificationResponse } from './dto/undelivered-notification.response.dto';
import { NotificationAddressNotSetException } from './errors/notification-address-not-set.exception';
import { UndeliveredNotificationNotFoundException } from './errors/undelivered-notification-not-found.exception';
import {
  RESEND_ALL_LIMIT,
  UndeliveredNotificationsService,
} from './undelivered-notifications.service';

/** Admin surface for undelivered notifications. Acts on the default organization (ADR 0065). */
@ApiTags(API_TAGS.adminNotifications.name)
@Controller('v1/admin/notifications/undelivered')
export class AdminUndeliveredNotificationsController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly undeliveredNotificationsService: UndeliveredNotificationsService,
  ) {}

  @Get()
  @AdminRoute({ resource: 'notification', action: 'read' })
  @ApiOperation({
    operationId: 'listAdminUndeliveredNotifications',
    summary: "List the organization's undelivered notifications",
    description:
      'One page of the notifications the Conductor gave up delivering, newest last attempt first.',
  })
  @ApiOkResponse({
    type: ListUndeliveredNotificationsResponseDto,
    description: 'One page of undelivered notifications.',
  })
  @ApiErrorResponses(VALIDATION_ERROR)
  async list(@Query() query: PaginationQueryDto): Promise<ListUndeliveredNotificationsResponseDto> {
    const result = await this.undeliveredNotificationsService.list(
      await this.getOrganizationId(),
      query,
    );

    return {
      items: result.items.map(toUndeliveredNotificationResponse),
      meta: toPaginatedMeta(result),
    };
  }

  @Post('resend')
  @HttpCode(HttpStatus.OK)
  @AdminRoute({ resource: 'notification', action: 'resend' })
  @ApiOperation({
    operationId: 'resendAllUndeliveredNotifications',
    summary: 'Resend the most recent undelivered notifications',
    description:
      `Makes one signed attempt at each of the ${RESEND_ALL_LIMIT} most recent undelivered ` +
      'notifications and answers with the counts and the notifications that failed again. More ' +
      'stay on the list; call again for them. Each attempt is audited as ' +
      '`webhook.outbound_resend_requested` with `bulk: true`.',
  })
  @ApiOkResponse({
    type: NotificationResendAllResponseDto,
    description: 'How many attempts were made and delivered, and what is still undelivered.',
  })
  async resendAll(
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<NotificationResendAllResponseDto> {
    const result = await this.undeliveredNotificationsService.resendAll(
      await this.getOrganizationId(),
      { type: 'operator', operatorId: resolveOperatorId(request.adminSession) },
    );

    return {
      attempted: result.attempted,
      delivered: result.delivered,
      stillUndelivered: result.stillUndelivered.map(toUndeliveredNotificationResponse),
    };
  }

  @Post(':eventId/resend')
  @HttpCode(HttpStatus.OK)
  @AdminRoute({ resource: 'notification', action: 'resend' })
  @ApiOperation({
    operationId: 'resendAdminUndeliveredNotification',
    summary: "Resend one of the organization's undelivered notifications",
    description:
      'Makes one signed attempt now, with the same `webhook-id`, and answers with its outcome. ' +
      'A failed attempt answers `200` with `delivered: false` and keeps the notification on the ' +
      'list. Audited as `webhook.outbound_resend_requested`.',
  })
  @ApiParam({
    name: 'eventId',
    format: 'uuid',
    description: "The notification's event ID.",
  })
  @ApiOkResponse({
    type: NotificationResendResponseDto,
    description: 'The outcome of the attempt.',
  })
  @ApiErrorResponses(
    VALIDATION_ERROR,
    UndeliveredNotificationNotFoundException,
    NotificationAddressNotSetException,
  )
  async resend(
    @Req() request: AdminAuthenticatedRequest,
    @Param() { eventId }: NotificationEventIdParamsDto,
  ): Promise<NotificationResendResponseDto> {
    const outcome = await this.undeliveredNotificationsService.resend(
      await this.getOrganizationId(),
      eventId,
      { type: 'operator', operatorId: resolveOperatorId(request.adminSession) },
    );

    return toNotificationResendResponse(outcome);
  }

  private getOrganizationId(): Promise<string> {
    return this.organizationsRepository.getDefaultId(this.dataSource.manager);
  }
}
