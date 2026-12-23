import { createHmac } from 'node:crypto';
import { BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WorkflowStatus } from '@tsh/ddl-schema';
import { DataSource, EntityManager } from 'typeorm';
import { AppConfig } from '../config/app.config';
import { ClientWebhookUrlResolver } from '../config/client-webhook-url-resolver';
import { ConnectorExecutionResult } from '../connectors/ports/connector-execution-result';
import type { ConnectorExecutionPort } from '../connectors/ports/connector-execution.port';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { Workflow } from '../workflows/domain/workflow';
import { WorkflowEntity } from '../workflows/entity/workflow.entity';
import { WorkflowVersionEntity } from '../workflows/entity/workflow-version.entity';
import { ConnectorSettingsService } from '../connectors/connector-settings.service';
import {
  CALLBACK_SIGNING_SECRET_KEY,
  CallbackSignatureVerifier,
} from './callback-signature/callback-signature.verifier';
import { CallbackSignatureInvalidException } from './errors/callback-signature-invalid.exception';
import {
  BusinessStakeholdersUpdatedPayload,
  WebhookEventPayload,
  WebhookEventType,
} from './webhook-event';
import { WebhookRepository } from './webhook.repository';
import { WebhookService } from './webhook.service';

/** Stands in for the `connectors` row that stores each adapter's `callbackSigningSecret`. */
const createConnectorSettingsService = (
  callbackSecrets: Record<string, string | readonly string[]>,
) =>
  ({
    resolve: jest.fn().mockImplementation(async (adapter: { id: string }) => {
      const stored = callbackSecrets[adapter.id];

      return {
        find: (key: string) =>
          key === CALLBACK_SIGNING_SECRET_KEY
            ? Array.isArray(stored)
              ? stored.join(',')
              : (stored as string | undefined)
            : undefined,
        get: () => {
          throw new Error('unused');
        },
      };
    }),
  }) as unknown as ConnectorSettingsService;

describe('WebhookService', () => {
  const manager = {} as EntityManager;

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

  const createOnboarding = (overrides: Partial<OnboardingEntity> = {}): OnboardingEntity =>
    Object.assign(new OnboardingEntity(), {
      id: '01912345-6789-7abc-8def-0123456789aa',
      organizationId: '01912345-6789-7abc-8def-0123456789cc',
      workflowVersionId: '01912345-6789-7abc-8def-0123456789wv',
      workflowVersion: Object.assign(new WorkflowVersionEntity(), {
        version: 3,
        workflow: Object.assign(new WorkflowEntity(), { key: 'passport-check' }),
      }),
      status: 'awaiting_user' as WorkflowStatus,
      currentStep: 'capture_alias',
      completedAt: null,
      ...overrides,
    });

  const createWorkflow = (overrides?: {
    rootPath?: string;
    effectivePath?: string;
    disableEffective?: boolean;
  }): Workflow => {
    const rootPath = overrides?.rootPath ?? 'state-changed';
    const effectivePath = overrides?.effectivePath;
    const disableEffective = overrides?.disableEffective ?? false;

    return {
      getRootNotifyWebhook: jest.fn().mockReturnValue(rootPath ? { path: rootPath } : undefined),
      getEffectiveNotifyWebhookForTransition: jest.fn().mockImplementation(() => {
        if (disableEffective) {
          return undefined;
        }

        if (!effectivePath) {
          return { path: rootPath };
        }

        return { path: effectivePath };
      }),
    } as unknown as Workflow;
  };

  const createCallbackSignatureVerifier = (
    callbackSecrets: Record<string, string | readonly string[]> = {},
  ) =>
    new CallbackSignatureVerifier(
      {
        get: jest.fn().mockImplementation((key: string) => {
          if (key === 'CONNECTOR_CALLBACK_UNSIGNED_TYPES') {
            return '';
          }

          throw new Error(`Unexpected config key: ${key}`);
        }),
        getOrThrow: jest.fn().mockImplementation((key: string) => {
          if (key === 'NODE_ENV') {
            return 'test';
          }

          throw new Error(`Unexpected config key: ${key}`);
        }),
      } as unknown as ConfigService<AppConfig, true>,
      createConnectorSettingsService(callbackSecrets),
    );

  const createHarness = (
    transactionManager: EntityManager = manager,
    dataSourceManager: EntityManager = manager,
    connectorExecutionPort?: ConnectorExecutionPort,
    callbackSignatureVerifier: CallbackSignatureVerifier = createCallbackSignatureVerifier(),
  ) => {
    const dataSource = {
      manager: dataSourceManager,
      transaction: jest.fn(async (callback: (manager: EntityManager) => unknown) =>
        callback(transactionManager),
      ),
    } as unknown as DataSource;
    const webhookRepository = {
      createPending: jest.fn(),
      createUnsent: jest.fn(),
      findById: jest.fn(),
      claimPendingForDelivery: jest.fn(),
      markDeliveredFromSending: jest.fn(),
      finalizeFailedClaimFromSending: jest.fn(),
    } as unknown as WebhookRepository;
    const clientWebhookUrlResolver = {
      resolve: jest.fn(),
    } as unknown as ClientWebhookUrlResolver;
    const auditService = {
      logWebhook: jest.fn().mockResolvedValue(undefined),
    };
    const webhookQueueService = {
      enqueue: jest.fn().mockResolvedValue(undefined),
    };
    const organizationSettingsService = {
      findGeneralNotificationUrl: jest.fn(),
    };

    return {
      service: new WebhookService(
        webhookRepository,
        clientWebhookUrlResolver,
        dataSource,
        webhookQueueService as never,
        callbackSignatureVerifier,
        organizationSettingsService as never,
        connectorExecutionPort,
        auditService as never,
      ),
      organizationSettingsService,
      dataSource,
      webhookRepository,
      clientWebhookUrlResolver,
      webhookQueueService,
      transactionManager,
      auditService,
    };
  };

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('no-ops notify for undefined effective webhook declaration', async () => {
    const harness = createHarness();
    const workflow = createWorkflow({ rootPath: '' });

    await expect(harness.service.notify(createOnboarding(), workflow)).resolves.toBeUndefined();

    expect(harness.clientWebhookUrlResolver.resolve).not.toHaveBeenCalled();
    expect(harness.webhookRepository.createPending).not.toHaveBeenCalled();
  });

  it('logs a suppression diagnostic and writes a suppression audit row when no webhook declaration is configured', async () => {
    const harness = createHarness();
    const workflow = createWorkflow({ rootPath: '' });
    const onboarding = createOnboarding();
    const loggerSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_notification_suppressed',
        resourceType: 'onboarding',
        resourceId: onboarding.id,
        metadata: expect.objectContaining({
          operation: 'notify',
          reason: 'no_configured_webhook',
        }),
      }),
    );
    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_NOTIFICATION_SUPPRESSED onboardingId=${onboarding.id} operation=notify reason=no_configured_webhook`,
    );
  });

  it('does not fail notify when the suppression audit write rejects', async () => {
    const harness = createHarness();
    const workflow = createWorkflow({ rootPath: '' });
    const onboarding = createOnboarding();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(new Error('audit failed'));

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalled();
  });

  it('logs a suppression diagnostic and writes a suppression audit row for notifyError when no root webhook declaration is configured', async () => {
    const harness = createHarness();
    const workflow = createWorkflow({ rootPath: '' });
    const onboarding = createOnboarding();
    const loggerSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    onboarding.capturePreMutationWebhookSnapshot();

    await expect(
      harness.service.notifyError(new Error('lifecycle failed'), onboarding, workflow),
    ).resolves.toBeUndefined();

    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_notification_suppressed',
        resourceType: 'onboarding',
        resourceId: onboarding.id,
        metadata: expect.objectContaining({
          operation: 'notify_error',
          reason: 'no_configured_webhook',
        }),
      }),
    );
    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_NOTIFICATION_SUPPRESSED onboardingId=${onboarding.id} operation=notify_error reason=no_configured_webhook`,
    );
  });

  it('uses pre-mutation snapshot and root declaration in notifyError', async () => {
    const transactionManager = { id: 'transaction-manager' } as unknown as EntityManager;
    const dataSourceManager = { id: 'data-source-manager' } as unknown as EntityManager;
    const harness = createHarness(transactionManager, dataSourceManager);
    const onboarding = createOnboarding({
      status: 'awaiting_user',
      currentStep: 'capture_alias',
      completedAt: null,
    });
    const workflow = createWorkflow({ rootPath: 'state-changed' });
    const outboxEntry = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };

    onboarding.capturePreMutationWebhookSnapshot();
    onboarding.status = 'approved';
    onboarding.currentStep = null;
    onboarding.completedAt = new Date('2026-07-22T10:00:00.000Z');

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);

    await harness.service.notifyError(new Error('lifecycle failed'), onboarding, workflow);

    expect(harness.dataSource.transaction).toHaveBeenCalled();
    expect(harness.webhookRepository.createPending).toHaveBeenCalledWith(
      transactionManager,
      expect.objectContaining({
        onboardingId: onboarding.id,
        endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
        payload: expect.objectContaining({
          onboarding: expect.objectContaining({
            status: 'awaiting_user',
            currentStep: 'capture_alias',
            completedAt: null,
          }),
        }),
      }),
    );
  });

  it('no-ops notifyError when root declaration is absent', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding();
    const workflow = createWorkflow({ rootPath: '' });
    onboarding.capturePreMutationWebhookSnapshot();

    await expect(
      harness.service.notifyError(new Error('lifecycle failed'), onboarding, workflow),
    ).resolves.toBeUndefined();

    expect(harness.clientWebhookUrlResolver.resolve).not.toHaveBeenCalled();
    expect(harness.webhookRepository.createPending).not.toHaveBeenCalled();
  });

  it('delegates notifyError to outbox enqueue/delivery when root declaration is available', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding();
    const workflow = createWorkflow({ rootPath: 'state-changed' });
    const outboxEntry = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };

    onboarding.capturePreMutationWebhookSnapshot();

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);

    await expect(
      harness.service.notifyError(new Error('lifecycle failed'), onboarding, workflow),
    ).resolves.toBeUndefined();

    expect(harness.webhookRepository.createPending).toHaveBeenCalledTimes(1);
  });

  it('creates a PENDING notification intent transactionally and preserves immediate delivery', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    const outboxEntry = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(harness.clientWebhookUrlResolver.resolve).toHaveBeenCalledWith('state-changed');
    expect(harness.dataSource.transaction).toHaveBeenCalled();
    expect(harness.webhookRepository.createPending).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        onboardingId: onboarding.id,
        organizationId: onboarding.organizationId,
        eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
        endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      }),
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_intent_created',
        resourceType: 'client_webhook_outbox',
        resourceId: outboxEntry.id,
        metadata: expect.objectContaining({
          payload: outboxEntry.payload,
        }),
      }),
    );
  });

  it('contains PENDING intent creation failures in notify', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    const loggerSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockRejectedValue(
      new Error('create pending failed'),
    );

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(harness.webhookRepository.createPending).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        onboardingId: onboarding.id,
        eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
        endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      }),
    );
    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_OUTBOX_PERSISTENCE_FAILED onboardingId=${onboarding.id} reason=create pending failed`,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_intent_failed',
        resourceType: 'onboarding',
        resourceId: onboarding.id,
        metadata: expect.objectContaining({
          reason: 'intent_failed',
          errorName: 'Error',
        }),
      }),
    );
  });

  it('writes webhook.outbound_intent_failed when the persisted row cannot be enqueued', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    const outboxEntry = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      endpointUrl: 'https://client.example/webhooks/onboarding/state-changed',
      payload: createPayload(),
    };
    const loggerSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);
    harness.webhookQueueService.enqueue.mockRejectedValueOnce(new Error('queue unavailable'));

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_OUTBOX_ENQUEUE_FAILED outboxId=${outboxEntry.id} reason=queue unavailable`,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_intent_failed',
        resourceType: 'onboarding',
        resourceId: onboarding.id,
        metadata: expect.objectContaining({
          reason: 'outbox_enqueue_failed',
          errorName: 'WebhookOutboxQueueWakeUpError',
          outboxId: outboxEntry.id,
        }),
      }),
    );
  });

  it('does not fail notify when the intent-failed audit write rejects', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockRejectedValue(
      new Error('create pending failed'),
    );
    (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(new Error('audit failed'));

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();
  });

  it('writes webhook.outbound_notification_dropped for a notify failure that is neither a persistence nor an enqueue error', async () => {
    // `logNotifyFailure`'s generic branch is unreachable through `notify`/`notifyError` today,
    // because `enqueueOutbox` already swallows every error internally without rethrowing (see
    // its own catch block). It is exercised directly here so gap G-8 stays covered per the plan;
    // flagged for the maintainer in the delegation report rather than "fixed" under this task.
    const harness = createHarness();
    const onboarding = createOnboarding();
    const loggerSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await (
      harness.service as unknown as {
        logNotifyFailure: (
          error: unknown,
          onboardingId: string,
          eventType: WebhookEventType,
        ) => Promise<void>;
      }
    ).logNotifyFailure(
      new Error('unexpected failure'),
      onboarding.id,
      WebhookEventType.ONBOARDING_STATE_CHANGED,
    );

    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_NOTIFY_FAILED onboardingId=${onboarding.id} reason=unexpected failure`,
    );
    expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.outbound_notification_dropped',
        resourceType: 'onboarding',
        resourceId: onboarding.id,
        metadata: expect.objectContaining({ reason: 'notify_failed', errorName: 'Error' }),
      }),
    );
  });

  it('does not fail logNotifyFailure when the notification-dropped audit write rejects', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(new Error('audit failed'));

    await expect(
      (
        harness.service as unknown as {
          logNotifyFailure: (
            error: unknown,
            onboardingId: string,
            eventType: WebhookEventType,
          ) => Promise<void>;
        }
      ).logNotifyFailure(
        new Error('unexpected failure'),
        onboarding.id,
        WebhookEventType.ONBOARDING_STATE_CHANGED,
      ),
    ).resolves.toBeUndefined();
  });

  it('never writes the raw exception message into outbound_intent_failed or outbound_notification_dropped audit metadata', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    const sentinel = 'SENTINEL_SECRET_TOKEN_abc123';
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockReturnValue(
      'https://client.example/webhooks/onboarding/state-changed',
    );
    (harness.webhookRepository.createPending as jest.Mock).mockRejectedValue(new Error(sentinel));

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    await (
      harness.service as unknown as {
        logNotifyFailure: (
          error: unknown,
          onboardingId: string,
          eventType: WebhookEventType,
        ) => Promise<void>;
      }
    ).logNotifyFailure(
      new Error(sentinel),
      onboarding.id,
      WebhookEventType.ONBOARDING_STATE_CHANGED,
    );

    expect((harness.auditService.logWebhook as jest.Mock).mock.calls.length).toBeGreaterThan(0);
    for (const call of (harness.auditService.logWebhook as jest.Mock).mock.calls) {
      expect(JSON.stringify(call[1].metadata)).not.toContain(sentinel);
    }
  });

  it('logs and no-ops notify when optional webhook configuration is invalid', async () => {
    const harness = createHarness();
    const onboarding = createOnboarding({ currentStep: 'confirm_identity' });
    const workflow = createWorkflow({ effectivePath: 'state-changed' });
    const loggerSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    onboarding.setLifecycleTakenTransition({ status: 'success', target: 'approved' });

    (harness.clientWebhookUrlResolver.resolve as jest.Mock).mockImplementation(() => {
      throw new Error('CLIENT_WEBHOOK_BASE_URL is required when webhook declaration is configured');
    });

    await expect(harness.service.notify(onboarding, workflow)).resolves.toBeUndefined();

    expect(harness.webhookRepository.createPending).not.toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalledWith(
      `CLIENT_WEBHOOK_OUTBOX_PERSISTENCE_FAILED onboardingId=${onboarding.id} reason=CLIENT_WEBHOOK_BASE_URL is required when webhook declaration is configured`,
    );
  });

  describe('notifyOrganization', () => {
    const organizationId = 'org-1';
    const businessPayload: BusinessStakeholdersUpdatedPayload = {
      version: 1,
      event: {
        id: '01912345-6789-7abc-8def-0123456789b1',
        type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        occurredAt: '2026-07-22T10:00:00.000Z',
      },
      business: { id: '01912345-6789-7abc-8def-0123456789b2' },
    };
    const outboxEntry = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      payload: businessPayload,
    };

    it('queues a pending row to the general notification address and wakes the queue', async () => {
      const harness = createHarness();
      harness.organizationSettingsService.findGeneralNotificationUrl.mockResolvedValue(
        'https://client.example/general',
      );
      (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);

      await expect(
        harness.service.notifyOrganization(organizationId, businessPayload),
      ).resolves.toBeUndefined();

      expect(harness.organizationSettingsService.findGeneralNotificationUrl).toHaveBeenCalledWith(
        manager,
        organizationId,
      );
      expect(harness.clientWebhookUrlResolver.resolve).not.toHaveBeenCalled();
      expect(harness.webhookRepository.createPending).toHaveBeenCalledWith(
        harness.transactionManager,
        {
          onboardingId: null,
          organizationId,
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          endpointUrl: 'https://client.example/general',
          payload: businessPayload,
        },
      );
      expect(harness.webhookRepository.createUnsent).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        harness.transactionManager,
        expect.objectContaining({
          action: 'webhook.outbound_intent_created',
          resourceType: 'client_webhook_outbox',
          resourceId: outboxEntry.id,
          metadata: expect.objectContaining({ businessId: businessPayload.business.id }),
        }),
      );
      expect(harness.webhookQueueService.enqueue).toHaveBeenCalledWith(outboxEntry.id);
    });

    it('keeps an unsent row and audits it, without waking the queue, when no address is set', async () => {
      const harness = createHarness();
      harness.organizationSettingsService.findGeneralNotificationUrl.mockResolvedValue(undefined);
      (harness.webhookRepository.createUnsent as jest.Mock).mockResolvedValue(outboxEntry);

      await expect(
        harness.service.notifyOrganization(organizationId, businessPayload),
      ).resolves.toBeUndefined();

      expect(harness.webhookRepository.createUnsent).toHaveBeenCalledWith(
        harness.transactionManager,
        {
          onboardingId: null,
          organizationId,
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          payload: businessPayload,
        },
      );
      expect(harness.webhookRepository.createPending).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(harness.transactionManager, {
        action: 'webhook.outbound_notification_unsent',
        resourceType: 'client_webhook_outbox',
        resourceId: outboxEntry.id,
        metadata: {
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          reason: 'no_general_notification_address',
          businessId: businessPayload.business.id,
        },
      });
      expect(harness.webhookQueueService.enqueue).not.toHaveBeenCalled();
    });

    it('swallows and audits a failure to write the unsent row against the business', async () => {
      const harness = createHarness();
      harness.organizationSettingsService.findGeneralNotificationUrl.mockResolvedValue(undefined);
      (harness.webhookRepository.createUnsent as jest.Mock).mockRejectedValue(
        new Error('insert failed'),
      );
      const loggerSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(
        harness.service.notifyOrganization(organizationId, businessPayload),
      ).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledWith(
        `CLIENT_WEBHOOK_OUTBOX_PERSISTENCE_FAILED businessId=${businessPayload.business.id} reason=insert failed`,
      );
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(manager, {
        action: 'webhook.outbound_intent_failed',
        resourceType: 'business',
        resourceId: businessPayload.business.id,
        metadata: {
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          reason: 'intent_failed',
          errorName: 'Error',
          outboxId: null,
        },
      });
    });

    it('swallows and audits a failure to read the address', async () => {
      const harness = createHarness();
      harness.organizationSettingsService.findGeneralNotificationUrl.mockRejectedValue(
        new Error('read failed'),
      );
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(
        harness.service.notifyOrganization(organizationId, businessPayload),
      ).resolves.toBeUndefined();

      expect(harness.webhookRepository.createPending).not.toHaveBeenCalled();
      expect(harness.webhookRepository.createUnsent).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'webhook.outbound_intent_failed',
          resourceType: 'business',
          resourceId: businessPayload.business.id,
        }),
      );
    });

    it('swallows and audits a failed queue wake-up against the business', async () => {
      const harness = createHarness();
      harness.organizationSettingsService.findGeneralNotificationUrl.mockResolvedValue(
        'https://client.example/general',
      );
      (harness.webhookRepository.createPending as jest.Mock).mockResolvedValue(outboxEntry);
      harness.webhookQueueService.enqueue.mockRejectedValue(new Error('redis down'));
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(
        harness.service.notifyOrganization(organizationId, businessPayload),
      ).resolves.toBeUndefined();

      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(manager, {
        action: 'webhook.outbound_intent_failed',
        resourceType: 'business',
        resourceId: businessPayload.business.id,
        metadata: {
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          reason: 'outbox_enqueue_failed',
          errorName: 'WebhookOutboxQueueWakeUpError',
          outboxId: outboxEntry.id,
        },
      });
    });
  });

  describe('process', () => {
    it('delegates validation and mapping to the resolved adapter and returns the mapped callback result', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn(),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);
      const mapCallbackResult = jest.fn().mockResolvedValue({
        onboardingId: 'onboarding-1',
        submittedData: { acceptedTerms: true },
        resolvedConnector: { connectorOrder: 2 },
        result: ConnectorExecutionResult.accepted(),
      });

      connectorExecutionPort.findAdapterById.mockReturnValue({
        name: 'mock_async_callback',
        id: 'mock_async_callback',
        type: 'kyc',
        supportsAsyncCallback: true,
        callbackAuth: { kind: 'none', justification: 'test fixture' },
        execute: jest.fn(),
        mapCallbackResult,
      });

      await expect(
        harness.service.process(manager, {
          providerKey: 'mock_async_callback',
          rawBody: new Uint8Array([1, 2, 3]),
          headers: { 'X-Test': 'value' },
        }),
      ).resolves.toEqual({
        onboardingId: 'onboarding-1',
        submittedData: { acceptedTerms: true },
        providerIdentity: 'mock_async_callback',
        resolvedConnector: {
          connectorOrder: 2,
          result: ConnectorExecutionResult.accepted(),
        },
      });

      expect(mapCallbackResult).toHaveBeenCalledWith({
        rawBody: expect.any(Uint8Array),
        headers: { 'x-test': 'value' },
      });
      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'webhook.inbound_signature_skipped',
          resourceType: 'provider_callback',
          resourceId: 'mock_async_callback',
          metadata: { outcome: 'skipped_unsigned_connector' },
        }),
      );
    });

    it('does not fail process when the signature-skip audit write rejects', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn(),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);
      const mapCallbackResult = jest.fn().mockResolvedValue({
        onboardingId: 'onboarding-1',
        submittedData: { acceptedTerms: true },
        resolvedConnector: { connectorOrder: 2 },
        result: ConnectorExecutionResult.accepted(),
      });

      connectorExecutionPort.findAdapterById.mockReturnValue({
        name: 'mock_async_callback',
        id: 'mock_async_callback',
        type: 'kyc',
        supportsAsyncCallback: true,
        callbackAuth: { kind: 'none', justification: 'test fixture' },
        execute: jest.fn(),
        mapCallbackResult,
      });
      (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(
        new Error('audit failed'),
      );

      await expect(
        harness.service.process(manager, {
          providerKey: 'mock_async_callback',
          rawBody: new Uint8Array([1, 2, 3]),
          headers: {},
        }),
      ).resolves.toMatchObject({ onboardingId: 'onboarding-1' });
    });

    it('rejects malformed provider keys before adapter resolution', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn(),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);

      await expect(
        harness.service.process(manager, {
          providerKey: 'MOCK-ASYNC-CALLBACK',
          rawBody: new Uint8Array([1]),
          headers: {},
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(connectorExecutionPort.findAdapterById).not.toHaveBeenCalled();
    });

    it('fails closed when callback adapter resolution fails', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockImplementation(() => {
          throw new Error('missing adapter');
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);

      await expect(
        harness.service.process(manager, {
          providerKey: 'mock_async_callback',
          rawBody: new Uint8Array([1]),
          headers: {},
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('writes a mapping-failed webhook audit event when the adapter mapping throws', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockReturnValue({
          name: 'mock_async_callback',
          id: 'mock_async_callback',
          type: 'kyc',
          supportsAsyncCallback: true,
          callbackAuth: { kind: 'none', justification: 'test fixture' },
          execute: jest.fn(),
          mapCallbackResult: jest.fn().mockRejectedValue(new Error('mapping blew up')),
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);

      await expect(
        harness.service.process(manager, {
          providerKey: 'mock_async_callback',
          rawBody: new Uint8Array([1]),
          headers: {},
        }),
      ).rejects.toThrow('mapping blew up');

      expect(harness.auditService.logWebhook).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'webhook.inbound_callback_mapping_failed',
          resourceType: 'provider_callback',
          metadata: { reason: 'mapping_failed' },
        }),
      );
    });

    it('verifies a signed callback before delegating to the adapter mapping', async () => {
      const signingSecret = 'callback-signing-value';
      const rawBody = new TextEncoder().encode('{"providerReference":"ref-1"}');
      const signature = createHmac('sha256', signingSecret).update(rawBody).digest('hex');
      const mapCallbackResult = jest.fn().mockResolvedValue({
        onboardingId: 'onboarding-1',
        submittedData: { acceptedTerms: true },
        resolvedConnector: { connectorOrder: 1 },
        result: ConnectorExecutionResult.accepted(),
      });
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockReturnValue({
          name: 'acme_kyc',
          id: 'acme_kyc',
          type: 'kyc',
          supportsAsyncCallback: true,
          callbackAuth: {
            kind: 'hmac',
            algorithm: 'sha256',
            signatureHeader: 'x-acme-signature',
            encoding: 'hex',
          },
          execute: jest.fn(),
          mapCallbackResult,
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(
        manager,
        manager,
        connectorExecutionPort,
        createCallbackSignatureVerifier({ acme_kyc: signingSecret }),
      );

      await expect(
        harness.service.process(manager, {
          providerKey: 'acme_kyc',
          rawBody,
          headers: { 'X-Acme-Signature': signature },
        }),
      ).resolves.toMatchObject({ onboardingId: 'onboarding-1' });

      expect(mapCallbackResult).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logWebhook).not.toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ action: 'webhook.inbound_signature_skipped' }),
      );
    });

    it('rejects an unsigned callback for a signed connector before any mapping', async () => {
      const mapCallbackResult = jest.fn();
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockReturnValue({
          name: 'acme_kyc',
          id: 'acme_kyc',
          type: 'kyc',
          supportsAsyncCallback: true,
          callbackAuth: {
            kind: 'hmac',
            algorithm: 'sha256',
            signatureHeader: 'x-acme-signature',
            encoding: 'hex',
          },
          execute: jest.fn(),
          mapCallbackResult,
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(
        manager,
        manager,
        connectorExecutionPort,
        createCallbackSignatureVerifier({ acme_kyc: 'callback-signing-value' }),
      );

      await expect(
        harness.service.process(manager, {
          providerKey: 'acme_kyc',
          rawBody: new Uint8Array([1, 2, 3]),
          headers: {},
        }),
      ).rejects.toBeInstanceOf(CallbackSignatureInvalidException);

      expect(mapCallbackResult).not.toHaveBeenCalled();
      expect(harness.auditService.logWebhook).not.toHaveBeenCalled();
    });

    it('fails closed when a callback-capable adapter declares no callback auth', async () => {
      const mapCallbackResult = jest.fn();
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockReturnValue({
          name: 'acme_kyc',
          id: 'acme_kyc',
          type: 'kyc',
          supportsAsyncCallback: true,
          execute: jest.fn(),
          mapCallbackResult,
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);

      await expect(
        harness.service.process(manager, {
          providerKey: 'acme_kyc',
          rawBody: new Uint8Array([1, 2, 3]),
          headers: {},
        }),
      ).rejects.toMatchObject({ reason: 'callback_auth_not_declared' });

      expect(mapCallbackResult).not.toHaveBeenCalled();
    });

    it('preserves the original mapping error when mapping-failed audit persistence fails', async () => {
      const connectorExecutionPort = {
        execute: jest.fn(),
        resume: jest.fn(),
        findAdapterById: jest.fn().mockReturnValue({
          name: 'mock_async_callback',
          id: 'mock_async_callback',
          type: 'kyc',
          supportsAsyncCallback: true,
          callbackAuth: { kind: 'none', justification: 'test fixture' },
          execute: jest.fn(),
          mapCallbackResult: jest.fn().mockRejectedValue(new Error('mapping blew up')),
        }),
      } as unknown as jest.Mocked<ConnectorExecutionPort>;
      const harness = createHarness(manager, manager, connectorExecutionPort);
      (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(
        new Error('audit failed'),
      );

      await expect(
        harness.service.process(manager, {
          providerKey: 'mock_async_callback',
          rawBody: new Uint8Array([1]),
          headers: {},
        }),
      ).rejects.toThrow('mapping blew up');
    });
  });
});
