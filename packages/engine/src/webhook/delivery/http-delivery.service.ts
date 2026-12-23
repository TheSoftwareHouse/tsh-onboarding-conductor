import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { AppConfig } from '../../config/app.config';
import { WebhookOutboxEntity, WebhookOutboxStatus } from '../entity/webhook-outbox.entity';
import { WebhookDeliveryFailedException } from '../errors/webhook-delivery-failed.exception';
import { WebhookSigningFailedError } from '../errors/webhook-signing-failed.error';
import { OutboundSigner } from '../../signing-secrets/outbound-signer';
import { findBusinessId, WebhookEventPayload } from '../webhook-event';
import { WebhookRepository } from '../webhook.repository';

/**
 * Why an attempt failed, on its `webhook.outbound_delivery_failed` row. `signing` means nothing was
 * sent, so a key problem on our side does not read as the client's endpoint being down, and the
 * attempt is given back instead of counting towards `max_attempts`.
 */
type DeliveryFailureReason = 'delivery_failed' | 'signing';

export type ResendOutcome = { delivered: boolean; entry: WebhookOutboxEntity };

/** What every outbound delivery audit row records about its notification; a business event has no onboarding. */
type DeliveryAuditContext = {
  onboardingId?: string;
  businessId?: string;
  eventType: string;
  attempt: number;
  payload: WebhookEventPayload;
};

@Injectable()
export class HttpDeliveryService {
  private readonly logger = new Logger(HttpDeliveryService.name);
  private readonly timeoutMs: number;

  constructor(
    private readonly webhookRepository: WebhookRepository,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly outboundSigner: OutboundSigner,
    @Optional() private readonly auditService?: AuditService,
  ) {
    this.timeoutMs = this.configService.getOrThrow<number>('CLIENT_WEBHOOK_TIMEOUT_MS');
  }

  async deliverDue(outboxId: string): Promise<void> {
    const claimedEntry = await this.dataSource.transaction(async (manager) => {
      const entry = await this.webhookRepository.claimPendingForDelivery(manager, outboxId, {
        dueCheck: true,
      });

      if (entry) {
        await this.auditService?.logWebhook(manager, {
          action: 'webhook.outbound_delivery_attempted',
          resourceType: 'client_webhook_outbox',
          resourceId: entry.id,
          metadata: this.toAuditContext(entry),
        });
      }

      return entry;
    });

    if (!claimedEntry) {
      await this.auditFinalizationNoop(this.dataSource.manager, outboxId, {
        reason: 'claim_lost',
      });
      return;
    }

    try {
      await this.deliverHttp(claimedEntry);
    } catch (error) {
      const finalized = await this.finalizeFailedDelivery(
        claimedEntry.id,
        this.toAuditContext(claimedEntry),
        error instanceof WebhookSigningFailedError ? 'signing' : 'delivery_failed',
      );
      if (!finalized) {
        return;
      }
      throw new WebhookDeliveryFailedException();
    }

    await this.markDelivered(claimedEntry.id, this.toAuditContext(claimedEntry));
  }

  /**
   * One signed attempt at an undelivered (`ERROR`) notification. Never re-enters automatic retry:
   * a failed attempt returns the row to `ERROR` with nothing scheduled. A signing failure sent
   * nothing, so it is audited as `signing` and its attempt is given back, as on a first delivery.
   * Returns `null` when the claim is lost (another resend won, or the row is no longer `ERROR`).
   *
   * @param endpointUrl The address to give a row that has none (an unsent notification, ADR 0080);
   * a row that already has one keeps it.
   */
  async resend(entry: WebhookOutboxEntity, endpointUrl?: string): Promise<ResendOutcome | null> {
    const claimedEntry = await this.dataSource.transaction(async (manager) => {
      const claimed = await this.webhookRepository.claimUndeliveredForResend(
        manager,
        entry.id,
        endpointUrl,
      );

      if (claimed) {
        await this.auditService?.logWebhook(manager, {
          action: 'webhook.outbound_delivery_attempted',
          resourceType: 'client_webhook_outbox',
          resourceId: claimed.id,
          metadata: this.toAuditContext(claimed),
        });
      }

      return claimed;
    });

    if (!claimedEntry) {
      return null;
    }

    const context = this.toAuditContext(claimedEntry);

    try {
      await this.deliverHttp(claimedEntry);
    } catch (error) {
      const reason: DeliveryFailureReason =
        error instanceof WebhookSigningFailedError ? 'signing' : 'delivery_failed';
      const failedEntry = await this.dataSource.transaction(async (manager) => {
        const failed =
          reason === 'signing'
            ? await this.webhookRepository.releaseResendClaimAfterSigningFailure(
                manager,
                claimedEntry.id,
              )
            : await this.webhookRepository.markResendFailed(manager, claimedEntry.id);
        if (failed) {
          await this.auditService?.logWebhook(manager, {
            action: 'webhook.outbound_delivery_failed',
            resourceType: 'client_webhook_outbox',
            resourceId: claimedEntry.id,
            metadata: {
              ...context,
              status: failed.status.toLowerCase(),
              reason,
            },
          });
        }
        return failed;
      });

      return { delivered: false, entry: failedEntry ?? claimedEntry };
    }

    await this.markDelivered(claimedEntry.id, context);

    return { delivered: true, entry: claimedEntry };
  }

  private toAuditContext(entry: WebhookOutboxEntity): DeliveryAuditContext {
    return {
      ...(entry.onboardingId === null
        ? { businessId: findBusinessId(entry.payload) }
        : { onboardingId: entry.onboardingId }),
      eventType: entry.eventType,
      attempt: entry.attempts,
      payload: entry.payload,
    };
  }

  private async deliverHttp(entry: WebhookOutboxEntity): Promise<void> {
    // An unsent row has no address yet (ADR 0080); only a resend may give it one.
    if (entry.endpointUrl === null) {
      throw new WebhookDeliveryFailedException();
    }

    const body = JSON.stringify(entry.payload);
    const signatureHeaders = await this.outboundSigner
      .sign(entry.organizationId, entry.payload.event.id, body)
      .catch(() => {
        throw new WebhookSigningFailedError();
      });
    const response = await fetch(entry.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Event-Id': entry.payload.event.id,
        ...signatureHeaders,
      },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new WebhookDeliveryFailedException();
    }
  }

  private async markDelivered(outboxId: string, context: DeliveryAuditContext): Promise<void> {
    const deliveryUpdated = await this.dataSource.transaction(async (manager) => {
      const updated = await this.webhookRepository.markDeliveredFromSending(
        manager,
        outboxId,
        new Date(),
      );
      if (updated) {
        await this.auditService?.logWebhook(manager, {
          action: 'webhook.outbound_delivery_succeeded',
          resourceType: 'client_webhook_outbox',
          resourceId: outboxId,
          metadata: {
            ...context,
            status: 'delivered',
          },
        });
      }
      return updated;
    });

    if (!deliveryUpdated) {
      const currentEntry = await this.webhookRepository.findById(this.dataSource.manager, outboxId);

      if (
        currentEntry?.status === WebhookOutboxStatus.ERROR ||
        currentEntry?.status === WebhookOutboxStatus.DELIVERED
      ) {
        this.logger.warn(
          `CLIENT_WEBHOOK_OUTBOX_DELIVERY_NOOP outboxId=${outboxId} reason=state_already_terminal`,
        );
        await this.auditFinalizationNoop(this.dataSource.manager, outboxId, {
          ...context,
          status: currentEntry.status.toLowerCase(),
          reason: 'state_already_terminal',
        });
        return;
      }

      await this.auditFinalizationNoop(this.dataSource.manager, outboxId, {
        ...context,
        status: currentEntry?.status?.toLowerCase(),
        reason: 'delivery_update_failed',
      });
      throw new Error('CLIENT_WEBHOOK_OUTBOX_DELIVERY_UPDATE_FAILED');
    }
  }

  private async finalizeFailedDelivery(
    outboxId: string,
    context: DeliveryAuditContext,
    reason: DeliveryFailureReason,
  ): Promise<boolean> {
    const finalizedEntry = await this.dataSource.transaction(async (manager) => {
      const entry =
        reason === 'signing'
          ? await this.webhookRepository.releaseClaimAfterSigningFailure(manager, outboxId)
          : await this.webhookRepository.finalizeFailedClaimFromSending(manager, outboxId);
      if (entry) {
        await this.auditService?.logWebhook(manager, {
          action: 'webhook.outbound_delivery_failed',
          resourceType: 'client_webhook_outbox',
          resourceId: outboxId,
          metadata: {
            ...context,
            status: entry.status.toLowerCase(),
            reason,
          },
        });
      }
      return entry;
    });

    if (finalizedEntry) {
      return true;
    }

    const currentEntry = await this.webhookRepository.findById(this.dataSource.manager, outboxId);

    if (currentEntry?.status === WebhookOutboxStatus.ERROR) {
      this.logger.warn(
        `CLIENT_WEBHOOK_OUTBOX_FINALIZATION_NOOP outboxId=${outboxId} reason=lease_expired`,
      );
      await this.auditFinalizationNoop(this.dataSource.manager, outboxId, {
        ...context,
        status: currentEntry.status.toLowerCase(),
        reason: 'lease_expired',
      });
      return false;
    }

    await this.auditFinalizationNoop(this.dataSource.manager, outboxId, {
      ...context,
      status: currentEntry?.status?.toLowerCase(),
      reason: 'finalization_update_failed',
    });
    throw new Error('CLIENT_WEBHOOK_OUTBOX_FINALIZATION_UPDATE_FAILED');
  }

  /**
   * Best-effort record of a delivery outcome lost with no other evidence: a claim that vanished
   * before delivery was attempted, a finalization that lost the race to an expired lease, or a
   * delivery/finalization state update that could not be confirmed. A failed write here is logged
   * and swallowed — it must never change what the caller returns or throws.
   */
  private async auditFinalizationNoop(
    manager: EntityManager,
    outboxId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.auditService?.logWebhook(manager, {
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: outboxId,
        metadata,
      });
    } catch (auditError) {
      this.logger.error(
        `Failed to record finalization no-op audit for outboxId=${outboxId}: ${
          auditError instanceof Error ? auditError.message : String(auditError)
        }`,
      );
    }
  }
}
