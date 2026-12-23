import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { ConsumerApiKey } from '../auth/consumer-api-key-verifier.port';
import { ConsumerKey, ConsumerRoute } from '../auth/consumer-route.decorator';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { PaginationQueryDto, toPaginatedMeta } from '../pagination';
import { ListUndeliveredNotificationsResponseDto } from './dto/list-undelivered-notifications.response.dto';
import { NotificationEventIdParamsDto } from './dto/notification-event-id.params.dto';
import {
  NotificationResendResponseDto,
  toNotificationResendResponse,
} from './dto/notification-resend.response.dto';
import { toUndeliveredNotificationResponse } from './dto/undelivered-notification.response.dto';
import { NotificationAddressNotSetException } from './errors/notification-address-not-set.exception';
import { UndeliveredNotificationNotFoundException } from './errors/undelivered-notification-not-found.exception';
import { UndeliveredNotificationsService } from './undelivered-notifications.service';

/** The integrator's view of its own undelivered notifications, behind the organization's API key. */
@ApiTags(API_TAGS.notifications.name)
@Controller('v1/notifications/undelivered')
export class UndeliveredNotificationsController {
  constructor(private readonly undeliveredNotificationsService: UndeliveredNotificationsService) {}

  @Get()
  @ConsumerRoute()
  @ApiOperation({
    operationId: 'listUndeliveredNotifications',
    summary: 'List undelivered notifications',
    description:
      'One page of the notifications the Conductor gave up delivering to the organization, ' +
      'newest last attempt first.',
  })
  @ApiOkResponse({
    type: ListUndeliveredNotificationsResponseDto,
    description: 'One page of undelivered notifications.',
  })
  @ApiErrorResponses(VALIDATION_ERROR)
  async list(
    @ConsumerKey() key: ConsumerApiKey | null,
    @Query() query: PaginationQueryDto,
  ): Promise<ListUndeliveredNotificationsResponseDto> {
    const result = await this.undeliveredNotificationsService.list(
      key?.organizationId ?? null,
      query,
    );

    return {
      items: result.items.map(toUndeliveredNotificationResponse),
      meta: toPaginatedMeta(result),
    };
  }

  @Post(':eventId/resend')
  @HttpCode(HttpStatus.OK)
  @ConsumerRoute()
  @ApiOperation({
    operationId: 'resendUndeliveredNotification',
    summary: 'Resend one undelivered notification',
    description:
      'Makes one signed attempt now, with the same `webhook-id`, and answers with its outcome. ' +
      'A failed attempt answers `200` with `delivered: false` and keeps the notification on the ' +
      'list; it never re-enters automatic retry. Audited as `webhook.outbound_resend_requested`.',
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
    @ConsumerKey() key: ConsumerApiKey | null,
    @Param() { eventId }: NotificationEventIdParamsDto,
  ): Promise<NotificationResendResponseDto> {
    const outcome = await this.undeliveredNotificationsService.resend(
      key?.organizationId ?? null,
      eventId,
      key ? { type: 'api_key', key } : { type: 'anonymous' },
    );

    return toNotificationResendResponse(outcome);
  }
}
