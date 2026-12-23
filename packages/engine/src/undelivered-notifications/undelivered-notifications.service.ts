import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import type { ResendActor } from '../audit/audit.types';
import { AppConfig } from '../config/app.config';
import { OrganizationSettingsService } from '../organization-settings/organization-settings.service';
import { MAX_PAGINATION_LIMIT, PaginationQueryDto, type PaginatedResult } from '../pagination';
import { HttpDeliveryService, type ResendOutcome } from '../webhook/delivery/http-delivery.service';
import type { WebhookOutboxEntity } from '../webhook/entity/webhook-outbox.entity';
import { findBusinessId } from '../webhook/webhook-event';
import { runBoundedConcurrently } from '../webhook/run-bounded-concurrently';
import { WebhookRepository } from '../webhook/webhook.repository';
import { NotificationAddressNotSetException } from './errors/notification-address-not-set.exception';
import { UndeliveredNotificationNotFoundException } from './errors/undelivered-notification-not-found.exception';

/**
 * The most notifications one "resend all" attempts. The request makes every attempt itself, so the
 * cap bounds how long it holds the admin's connection: when the receiver is down each attempt can
 * take `CLIENT_WEBHOOK_TIMEOUT_MS`, and an uncapped run after an outage outlives the HTTP timeouts
 * in front of the engine.
 */
export const RESEND_ALL_LIMIT = MAX_PAGINATION_LIMIT;

export type ResendAllResult = {
  attempted: number;
  delivered: number;
  stillUndelivered: WebhookOutboxEntity[];
};

/**
 * Lists the notifications the Conductor gave up delivering or could not send for lack of a general
 * notification address (outbox rows in `ERROR`) and resends them: one signed attempt each, audited
 * with who asked (ADR 0079, ADR 0080).
 */
@Injectable()
export class UndeliveredNotificationsService {
  private readonly concurrency: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly webhookRepository: WebhookRepository,
    private readonly httpDeliveryService: HttpDeliveryService,
    private readonly auditService: AuditService,
    private readonly organizationSettingsService: OrganizationSettingsService,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.concurrency = configService.getOrThrow<number>('WEBHOOK_OUTBOX_QUEUE_CONCURRENCY');
  }

  /** @param organizationId `null` lists every organization: consumer auth is off outside production. */
  async list(
    organizationId: string | null,
    query: PaginationQueryDto,
  ): Promise<PaginatedResult<WebhookOutboxEntity>> {
    return this.webhookRepository.findUndeliveredPage(
      this.dataSource.manager,
      organizationId,
      query,
    );
  }

  /**
   * One signed attempt at one notification.
   *
   * @throws UndeliveredNotificationNotFoundException for an unknown event ID, another
   * organization's, one already delivered, and one a concurrent resend is sending.
   * @throws NotificationAddressNotSetException for an unsent notification while the organization
   * still has no general notification address; nothing is claimed, sent or audited.
   */
  async resend(
    organizationId: string | null,
    eventId: string,
    actor: ResendActor,
  ): Promise<ResendOutcome> {
    const entry = await this.webhookRepository.findUndeliveredByEventId(
      this.dataSource.manager,
      organizationId,
      eventId,
    );

    if (!entry) {
      throw new UndeliveredNotificationNotFoundException();
    }

    const endpointUrl =
      entry.endpointUrl === null
        ? await this.organizationSettingsService.findGeneralNotificationUrl(
            this.dataSource.manager,
            entry.organizationId,
          )
        : undefined;

    if (entry.endpointUrl === null && endpointUrl === undefined) {
      throw new NotificationAddressNotSetException();
    }

    const outcome = await this.httpDeliveryService.resend(entry, endpointUrl);

    if (!outcome) {
      throw new UndeliveredNotificationNotFoundException();
    }

    await this.auditResend(actor, outcome);

    return outcome;
  }

  /**
   * Resends the `RESEND_ALL_LIMIT` undelivered notifications attempted least recently (unsent ones first),
   * `WEBHOOK_OUTBOX_QUEUE_CONCURRENCY` at once; a failed one moves to the back, so repeating it works
   * through the rest. While the organization has no general notification
   * address, unsent notifications are left out: neither attempted nor delivered, and still listed.
   */
  async resendAll(organizationId: string, actor: ResendActor): Promise<ResendAllResult> {
    const generalNotificationUrl =
      await this.organizationSettingsService.findGeneralNotificationUrl(
        this.dataSource.manager,
        organizationId,
      );
    const { items: entries } = await this.webhookRepository.findUndeliveredPage(
      this.dataSource.manager,
      organizationId,
      { page: 1, limit: RESEND_ALL_LIMIT },
      {
        oldestAttemptFirst: true,
        ...(generalNotificationUrl === undefined ? { withEndpointOnly: true as const } : {}),
      },
    );
    const outcomes: ResendOutcome[] = [];

    await runBoundedConcurrently(entries, this.concurrency, async (entry) => {
      // A lost claim means a concurrent resend took the row; it counts as neither attempted nor delivered.
      const outcome = await this.httpDeliveryService.resend(entry, generalNotificationUrl);

      if (outcome) {
        await this.auditResend(actor, outcome, { bulk: true });
        outcomes.push(outcome);
      }
    });

    return {
      attempted: outcomes.length,
      delivered: outcomes.filter(({ delivered }) => delivered).length,
      stillUndelivered: outcomes.filter(({ delivered }) => !delivered).map(({ entry }) => entry),
    };
  }

  private async auditResend(
    actor: ResendActor,
    { delivered, entry }: ResendOutcome,
    options: { bulk?: true } = {},
  ): Promise<void> {
    await this.auditService.logWebhookResend(this.dataSource, {
      actor,
      outboxId: entry.id,
      metadata: {
        eventId: entry.eventId,
        eventType: entry.eventType,
        ...(entry.onboardingId === null
          ? { businessId: findBusinessId(entry.payload) }
          : { onboardingId: entry.onboardingId }),
        delivered,
        ...options,
      },
    });
  }
}
