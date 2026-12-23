import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Webhook } from 'standardwebhooks';
import { DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { AppConfig } from '../../config/app.config';
import { OutboundSigner } from '../../signing-secrets/outbound-signer';
import type { SigningSecretsService } from '../../signing-secrets/signing-secrets.service';
import { WebhookOutboxStatus } from '../entity/webhook-outbox.entity';
import { WebhookDeliveryFailedException } from '../errors/webhook-delivery-failed.exception';
import { WebhookEventPayload, WebhookEventType } from '../webhook-event';
import { WebhookRepository } from '../webhook.repository';
import { HttpDeliveryService } from './http-delivery.service';

const SECRET = `whsec_${Buffer.alloc(32, 1).toString('base64')}`;
const ORGANIZATION_ID = '01912345-6789-7abc-8def-0123456789cc';

describe('HttpDeliveryService', () => {
  const createPayload = (): WebhookEventPayload => ({
    version: 1,
    event: {
      id: '01912345-6789-7abc-8def-0123456789ab',
      type: WebhookEventType.ONBOARDING_STATE_CHANGED,
      occurredAt: '2026-07-21T10:00:00.000Z',
    },
    onboarding: {
      id: '01912345-6789-7abc-8def-0123456789aa',
      workflowId: 'passport-check',
      workflowVersion: 1,
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      completedAt: null,
    },
  });

  const createHarness = (timeoutMs = 5000) => {
    const manager = {} as never;
    const dataSource = {
      manager,
      transaction: jest.fn(async (callback: (manager: never) => unknown) => callback(manager)),
    } as unknown as DataSource;
    const webhookRepository = {
      claimPendingForDelivery: jest.fn(),
      markDeliveredFromSending: jest.fn(),
      finalizeFailedClaimFromSending: jest.fn(),
      releaseClaimAfterSigningFailure: jest.fn(),
      findById: jest.fn(),
      claimUndeliveredForResend: jest.fn(),
      markResendFailed: jest.fn(),
      releaseResendClaimAfterSigningFailure: jest.fn(),
    } as unknown as WebhookRepository;
    const configService = {
      getOrThrow: jest.fn().mockImplementation((key: string) => {
        if (key === 'CLIENT_WEBHOOK_TIMEOUT_MS') {
          return timeoutMs;
        }

        throw new Error(`Unexpected config key: ${key}`);
      }),
    } as unknown as ConfigService<AppConfig, true>;
    const auditService = {
      logWebhook: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const signingSecrets = {
      getOrCreateCurrent: jest.fn().mockResolvedValue({
        secret: SECRET,
        previousSecret: null,
        previousExpiresAt: null,
      }),
    } as unknown as jest.Mocked<SigningSecretsService>;

    return {
      service: new HttpDeliveryService(
        webhookRepository,
        dataSource,
        configService,
        new OutboundSigner(signingSecrets),
        auditService,
      ),
      signingSecrets,
      webhookRepository,
      dataSource,
      manager,
      configService,
      auditService,
    };
  };

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('claims a due pending row, posts the payload with the stable webhook id header, and marks it delivered', async () => {
    const harness = createHarness(2500);
    const claimedEntry = {
      id: 'outbox-1',
      organizationId: ORGANIZATION_ID,
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };
    const timeoutSignal = new AbortController().signal;
    const abortTimeoutSpy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(timeoutSignal);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

    await harness.service.deliverDue(claimedEntry.id);

    expect(abortTimeoutSpy).toHaveBeenCalledWith(2500);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://client.example/webhooks/onboarding/state-changed',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event-Id': claimedEntry.payload.event.id,
          'webhook-id': claimedEntry.payload.event.id,
          'webhook-timestamp': expect.any(String),
          'webhook-signature': expect.stringMatching(/^v1,\S+$/),
        },
        signal: timeoutSignal,
      }),
    );
    expect(harness.signingSecrets.getOrCreateCurrent).toHaveBeenCalledWith(ORGANIZATION_ID);
    expect(harness.webhookRepository.markDeliveredFromSending).toHaveBeenCalledWith(
      harness.manager,
      claimedEntry.id,
      expect.any(Date),
    );
  });

  it('sends the exact signed body with headers that verify with standardwebhooks', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-signed',
      organizationId: ORGANIZATION_ID,
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

    await harness.service.deliverDue(claimedEntry.id);

    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(init.body).toBe(JSON.stringify(claimedEntry.payload));
    expect(() => new Webhook(SECRET).verify(init.body as string, headers)).not.toThrow();
    expect(() => new Webhook(SECRET).verify(`${init.body as string} `, headers)).toThrow();
  });

  it('keeps webhook-id stable across attempts and signs each with a fresh timestamp', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-12-18T10:00:00.000Z'));
    try {
      const harness = createHarness();
      const claimedEntry = {
        id: 'outbox-retry',
        organizationId: ORGANIZATION_ID,
        endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
        payload: createPayload(),
      };
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
      (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
        claimedEntry,
      );
      (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

      await harness.service.deliverDue(claimedEntry.id);
      jest.setSystemTime(new Date('2026-12-18T10:00:30.000Z'));
      await harness.service.deliverDue(claimedEntry.id);

      const [first, second] = fetchSpy.mock.calls.map(
        ([, init]) => (init as RequestInit).headers as Record<string, string>,
      );
      expect(first['webhook-id']).toBe(claimedEntry.payload.event.id);
      expect(second['webhook-id']).toBe(first['webhook-id']);
      expect(second['webhook-timestamp']).not.toBe(first['webhook-timestamp']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives a signing failure its attempt back, audits it as signing and never calls fetch', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-sign-fail',
      organizationId: ORGANIZATION_ID,
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
    harness.signingSecrets.getOrCreateCurrent.mockRejectedValue(
      new Error('envelope for key 7 could not be decrypted'),
    );
    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.releaseClaimAfterSigningFailure as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.PENDING,
    });

    await expect(harness.service.deliverDue(claimedEntry.id)).rejects.toBeInstanceOf(
      WebhookDeliveryFailedException,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.webhookRepository.releaseClaimAfterSigningFailure).toHaveBeenCalledWith(
      harness.manager,
      claimedEntry.id,
    );
    expect(harness.webhookRepository.finalizeFailedClaimFromSending).not.toHaveBeenCalled();
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_delivery_failed',
        resourceId: claimedEntry.id,
        metadata: expect.objectContaining({ status: 'pending', reason: 'signing' }),
      }),
    );
    expect(JSON.stringify((harness.auditService.logWebhook as jest.Mock).mock.calls)).not.toContain(
      'decrypted',
    );
  });

  it('delivers a business event row and audits the attempt by business id, not onboarding id', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-business',
      organizationId: ORGANIZATION_ID,
      onboardingId: null,
      endpointUrl: 'https://client.example/notifications',
      eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
      attempts: 1,
      payload: {
        version: 1,
        event: {
          id: '01912345-6789-7abc-8def-0123456789bb',
          type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          occurredAt: '2026-12-23T10:00:00.000Z',
        },
        business: { id: 'business-1' },
      } satisfies WebhookEventPayload,
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

    await harness.service.deliverDue(claimedEntry.id);

    expect(fetchSpy).toHaveBeenCalledWith(claimedEntry.endpointUrl, expect.anything());
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_delivery_attempted',
        metadata: expect.objectContaining({ businessId: 'business-1' }),
      }),
    );
    expect(harness.auditService.logWebhook).not.toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        metadata: expect.objectContaining({ onboardingId: expect.anything() }),
      }),
    );
  });

  it('fails a claimed row that has no address as a delivery failure without calling fetch', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-no-address',
      organizationId: ORGANIZATION_ID,
      endpointUrl: null,
      payload: createPayload(),
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.finalizeFailedClaimFromSending as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.ERROR,
    });

    await expect(harness.service.deliverDue(claimedEntry.id)).rejects.toBeInstanceOf(
      WebhookDeliveryFailedException,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.webhookRepository.finalizeFailedClaimFromSending).toHaveBeenCalledWith(
      harness.manager,
      claimedEntry.id,
    );
  });

  it('finalizes failed delivery attempts from the database policy for non-2xx responses', async () => {
    const harness = createHarness(5000);
    const claimedEntry = {
      id: 'outbox-2',
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.finalizeFailedClaimFromSending as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.PENDING,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false } as Response);

    await expect(harness.service.deliverDue(claimedEntry.id)).rejects.toBeInstanceOf(
      WebhookDeliveryFailedException,
    );
    expect(harness.webhookRepository.finalizeFailedClaimFromSending).toHaveBeenCalledWith(
      harness.manager,
      claimedEntry.id,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_delivery_failed',
        metadata: expect.objectContaining({ reason: 'delivery_failed' }),
      }),
    );
  });

  it('logs a no-op when the claim loses to an expired lease during finalization', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-3',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };
    const loggerSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.finalizeFailedClaimFromSending as jest.Mock).mockResolvedValue(null);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.ERROR,
    });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'));

    await expect(harness.service.deliverDue(claimedEntry.id)).resolves.toBeUndefined();

    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_OUTBOX_FINALIZATION_NOOP outboxId=${claimedEntry.id} reason=lease_expired`,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: claimedEntry.id,
        metadata: expect.objectContaining({ reason: 'lease_expired', status: 'error' }),
      }),
    );
  });

  it('audits a lost claim and returns without attempting delivery', async () => {
    const harness = createHarness();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(null);

    await expect(harness.service.deliverDue('outbox-missing')).resolves.toBeUndefined();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: 'outbox-missing',
        metadata: { reason: 'claim_lost' },
      }),
    );
  });

  it('swallows a failed audit write for a lost claim and still returns without attempting delivery', async () => {
    const harness = createHarness();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(null);
    (harness.auditService.logWebhook as jest.Mock).mockRejectedValue(new Error('insert failed'));

    await expect(harness.service.deliverDue('outbox-missing')).resolves.toBeUndefined();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Failed to record finalization no-op audit for outboxId=outbox-missing',
      ),
    );
  });

  it('audits a delivery-update failure when the delivered-row update cannot be confirmed', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-4',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(false);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.PENDING,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);

    await expect(harness.service.deliverDue(claimedEntry.id)).rejects.toThrow(
      'CLIENT_WEBHOOK_OUTBOX_DELIVERY_UPDATE_FAILED',
    );

    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: claimedEntry.id,
        metadata: expect.objectContaining({
          reason: 'delivery_update_failed',
          status: 'pending',
        }),
      }),
    );
  });

  it('audits a state-already-terminal no-op when another worker already finalized the row as delivered', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-5',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };
    const loggerSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(false);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.DELIVERED,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);

    await expect(harness.service.deliverDue(claimedEntry.id)).resolves.toBeUndefined();

    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_OUTBOX_DELIVERY_NOOP outboxId=${claimedEntry.id} reason=state_already_terminal`,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: claimedEntry.id,
        metadata: expect.objectContaining({
          reason: 'state_already_terminal',
          status: 'delivered',
        }),
      }),
    );
  });

  it('audits a finalization-update failure when the failed-row update cannot be confirmed', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-6',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.finalizeFailedClaimFromSending as jest.Mock).mockResolvedValue(null);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.PENDING,
    });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'));

    await expect(harness.service.deliverDue(claimedEntry.id)).rejects.toThrow(
      'CLIENT_WEBHOOK_OUTBOX_FINALIZATION_UPDATE_FAILED',
    );

    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      harness.manager,
      expect.objectContaining({
        action: 'webhook.outbound_finalization_noop',
        resourceType: 'client_webhook_outbox',
        resourceId: claimedEntry.id,
        metadata: expect.objectContaining({
          reason: 'finalization_update_failed',
          status: 'pending',
        }),
      }),
    );
  });

  it('swallows a failed audit write for a lease-expired no-op and still returns without throwing', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-7',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.finalizeFailedClaimFromSending as jest.Mock).mockResolvedValue(null);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.ERROR,
    });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'));
    (harness.auditService.logWebhook as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('insert failed'));

    await expect(harness.service.deliverDue(claimedEntry.id)).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Failed to record finalization no-op audit for outboxId=${claimedEntry.id}`,
      ),
    );
  });

  it('swallows a failed audit write for a state-already-terminal no-op and still returns without throwing', async () => {
    const harness = createHarness();
    const claimedEntry = {
      id: 'outbox-8',
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    (harness.webhookRepository.claimPendingForDelivery as jest.Mock).mockResolvedValue(
      claimedEntry,
    );
    (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(false);
    (harness.webhookRepository.findById as jest.Mock).mockResolvedValue({
      id: claimedEntry.id,
      status: WebhookOutboxStatus.DELIVERED,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
    (harness.auditService.logWebhook as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('insert failed'));

    await expect(harness.service.deliverDue(claimedEntry.id)).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Failed to record finalization no-op audit for outboxId=${claimedEntry.id}`,
      ),
    );
  });

  describe('resend', () => {
    const createErrorEntry = () => ({
      id: 'outbox-resend',
      organizationId: ORGANIZATION_ID,
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      onboardingId: '01912345-6789-7abc-8def-0123456789aa',
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      attempts: 6,
      payload: createPayload(),
    });

    it('sends once, signed, with webhook-id equal to the event id, and marks it delivered', async () => {
      const harness = createHarness();
      const entry = createErrorEntry();
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
      (harness.webhookRepository.claimUndeliveredForResend as jest.Mock).mockResolvedValue(entry);
      (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

      const outcome = await harness.service.resend(entry as never);

      expect(outcome).toEqual({ delivered: true, entry });
      expect(harness.webhookRepository.claimUndeliveredForResend).toHaveBeenCalledWith(
        harness.manager,
        entry.id,
        undefined,
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, init] = fetchSpy.mock.calls[0];
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers['webhook-id']).toBe(entry.payload.event.id);
      expect(headers['webhook-signature']).toMatch(/^v1,\S+$/);
      expect(harness.webhookRepository.markDeliveredFromSending).toHaveBeenCalledWith(
        harness.manager,
        entry.id,
        expect.any(Date),
      );
      expect(harness.webhookRepository.markResendFailed).not.toHaveBeenCalled();
    });

    it('passes the address to the claim and audits a business notification by business id', async () => {
      const harness = createHarness();
      const address = 'https://client.example/notifications';
      const entry = {
        ...createErrorEntry(),
        onboardingId: null,
        endpointUrl: address,
        eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        payload: {
          version: 1,
          event: {
            id: '01912345-6789-7abc-8def-0123456789bb',
            type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
            occurredAt: '2026-12-23T10:00:00.000Z',
          },
          business: { id: 'business-1' },
        },
      };
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
      (harness.webhookRepository.claimUndeliveredForResend as jest.Mock).mockResolvedValue(entry);
      (harness.webhookRepository.markDeliveredFromSending as jest.Mock).mockResolvedValue(true);

      await harness.service.resend({ ...entry, endpointUrl: null } as never, address);

      expect(harness.webhookRepository.claimUndeliveredForResend).toHaveBeenCalledWith(
        harness.manager,
        entry.id,
        address,
      );
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        harness.manager,
        expect.objectContaining({
          action: 'webhook.outbound_delivery_succeeded',
          metadata: expect.objectContaining({ businessId: 'business-1' }),
        }),
      );
      expect(harness.auditService.logWebhook).not.toHaveBeenCalledWith(
        harness.manager,
        expect.objectContaining({
          metadata: expect.objectContaining({ onboardingId: expect.anything() }),
        }),
      );
    });

    it('returns delivered false via markResendFailed and never schedules a retry when fetch fails', async () => {
      const harness = createHarness();
      const entry = createErrorEntry();
      const failedEntry = { ...entry, status: WebhookOutboxStatus.ERROR };
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false } as Response);
      (harness.webhookRepository.claimUndeliveredForResend as jest.Mock).mockResolvedValue(entry);
      (harness.webhookRepository.markResendFailed as jest.Mock).mockResolvedValue(failedEntry);

      const outcome = await harness.service.resend(entry as never);

      expect(outcome).toEqual({ delivered: false, entry: failedEntry });
      expect(harness.webhookRepository.markResendFailed).toHaveBeenCalledWith(
        harness.manager,
        entry.id,
      );
      expect(harness.webhookRepository.finalizeFailedClaimFromSending).not.toHaveBeenCalled();
      expect(harness.webhookRepository.markDeliveredFromSending).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        harness.manager,
        expect.objectContaining({
          action: 'webhook.outbound_delivery_failed',
          metadata: expect.objectContaining({ status: 'error', reason: 'delivery_failed' }),
        }),
      );
    });

    it('returns delivered false without calling fetch when signing fails, audits it as signing and gives the attempt back', async () => {
      const harness = createHarness();
      const entry = createErrorEntry();
      const releasedEntry = {
        ...entry,
        attempts: entry.attempts - 1,
        status: WebhookOutboxStatus.ERROR,
      };
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
      harness.signingSecrets.getOrCreateCurrent.mockRejectedValue(new Error('no secret'));
      (harness.webhookRepository.claimUndeliveredForResend as jest.Mock).mockResolvedValue(entry);
      (
        harness.webhookRepository.releaseResendClaimAfterSigningFailure as jest.Mock
      ).mockResolvedValue(releasedEntry);

      const outcome = await harness.service.resend(entry as never);

      expect(outcome).toEqual({ delivered: false, entry: releasedEntry });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(harness.webhookRepository.releaseResendClaimAfterSigningFailure).toHaveBeenCalledWith(
        harness.manager,
        entry.id,
      );
      expect(harness.webhookRepository.markResendFailed).not.toHaveBeenCalled();
      expect(harness.webhookRepository.releaseClaimAfterSigningFailure).not.toHaveBeenCalled();
      expect(harness.webhookRepository.finalizeFailedClaimFromSending).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        harness.manager,
        expect.objectContaining({
          action: 'webhook.outbound_delivery_failed',
          resourceId: entry.id,
          metadata: expect.objectContaining({ status: 'error', reason: 'signing' }),
        }),
      );
    });

    it('returns null without calling fetch when the claim is lost', async () => {
      const harness = createHarness();
      const entry = createErrorEntry();
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true } as Response);
      (harness.webhookRepository.claimUndeliveredForResend as jest.Mock).mockResolvedValue(null);

      await expect(harness.service.resend(entry as never)).resolves.toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
