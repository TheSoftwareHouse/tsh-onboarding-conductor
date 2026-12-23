import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import type { ResendActor } from '../audit/audit.types';
import { OrganizationSettingsService } from '../organization-settings/organization-settings.service';
import { HttpDeliveryService } from '../webhook/delivery/http-delivery.service';
import { WebhookOutboxEntity } from '../webhook/entity/webhook-outbox.entity';
import { WebhookEventType } from '../webhook/webhook-event';
import { WebhookRepository } from '../webhook/webhook.repository';
import { NotificationAddressNotSetException } from './errors/notification-address-not-set.exception';
import { UndeliveredNotificationNotFoundException } from './errors/undelivered-notification-not-found.exception';
import {
  RESEND_ALL_LIMIT,
  UndeliveredNotificationsService,
} from './undelivered-notifications.service';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const GENERAL_URL = 'https://client.example/notifications';
const CONCURRENCY = 2;
const QUERY = { page: 1, limit: 20 };
const OPERATOR: ResendActor = { type: 'operator', operatorId: 'operator-1' };
const API_KEY: ResendActor = {
  type: 'api_key',
  key: { keyId: 'key-1', organizationId: ORG, name: 'Backend' },
};

function entry(id: string, organizationId = ORG): WebhookOutboxEntity {
  return Object.assign(new WebhookOutboxEntity(), {
    id,
    organizationId,
    onboardingId: `onboarding-${id}`,
    eventId: `event-${id}`,
    eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
    endpointUrl: 'https://client.example/webhooks',
    payload: { onboarding: { id: `onboarding-${id}` } },
    attempts: 6,
    lastAttemptedAt: new Date('2026-12-21T10:00:00.000Z'),
  });
}

function unsentEntry(id: string, organizationId = ORG): WebhookOutboxEntity {
  return Object.assign(entry(id, organizationId), {
    onboardingId: null,
    endpointUrl: null,
    eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
    payload: {
      version: 1,
      event: {
        id: `event-${id}`,
        type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        occurredAt: '2026-12-23T10:00:00.000Z',
      },
      business: { id: `business-${id}` },
    },
    attempts: 0,
    lastAttemptedAt: null,
  });
}

function createSut(rows: WebhookOutboxEntity[], generalNotificationUrl?: string) {
  const manager = {} as EntityManager;
  const dataSource = { manager } as unknown as jest.Mocked<DataSource>;
  const inOrganization = (row: WebhookOutboxEntity, organizationId: string | null) =>
    organizationId === null || row.organizationId === organizationId;
  const webhookRepository = {
    findUndeliveredPage: jest.fn(
      async (
        _m: EntityManager,
        organizationId: string | null,
        query: typeof QUERY,
        options: { withEndpointOnly?: true; oldestAttemptFirst?: true } = {},
      ) => {
        const matching = rows.filter(
          (row) =>
            inOrganization(row, organizationId) &&
            !(options.withEndpointOnly && row.endpointUrl === null),
        );
        const start = (query.page - 1) * query.limit;

        return {
          items: matching.slice(start, start + query.limit),
          total: matching.length,
          page: query.page,
          limit: query.limit,
          totalPages: Math.ceil(matching.length / query.limit),
        };
      },
    ),
    findUndeliveredByEventId: jest.fn(
      async (_m: EntityManager, organizationId: string | null, eventId: string) =>
        rows.find((row) => row.eventId === eventId && inOrganization(row, organizationId)),
    ),
  } as unknown as jest.Mocked<WebhookRepository>;
  const httpDeliveryService = {
    resend: jest.fn(async (row: WebhookOutboxEntity) => ({ delivered: true, entry: row })),
  } as unknown as jest.Mocked<HttpDeliveryService>;
  const auditService = {
    logWebhookResend: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<AuditService>;
  const organizationSettingsService = {
    findGeneralNotificationUrl: jest.fn().mockResolvedValue(generalNotificationUrl),
  } as unknown as jest.Mocked<OrganizationSettingsService>;
  const configService = {
    getOrThrow: jest.fn(() => CONCURRENCY),
  } as unknown as ConfigService<never, true>;
  const service = new UndeliveredNotificationsService(
    dataSource,
    webhookRepository,
    httpDeliveryService,
    auditService,
    organizationSettingsService,
    configService,
  );

  return {
    service,
    webhookRepository,
    httpDeliveryService,
    auditService,
    organizationSettingsService,
    manager,
  };
}

describe('UndeliveredNotificationsService', () => {
  describe('list', () => {
    it('scopes the page to the organization', async () => {
      const { service, webhookRepository, manager } = createSut([
        entry('a'),
        entry('b', OTHER_ORG),
      ]);

      const result = await service.list(ORG, QUERY);

      expect(webhookRepository.findUndeliveredPage).toHaveBeenCalledWith(manager, ORG, QUERY);
      expect(result.items.map((row) => row.id)).toEqual(['a']);
    });

    it('lists every organization for null', async () => {
      const { service } = createSut([entry('a'), entry('b', OTHER_ORG)]);

      const result = await service.list(null, QUERY);

      expect(result.items.map((row) => row.id)).toEqual(['a', 'b']);
    });
  });

  describe('resend', () => {
    it('resends once and audits once with the api key actor and the outcome', async () => {
      const { service, httpDeliveryService, auditService } = createSut([entry('a')]);

      const outcome = await service.resend(ORG, 'event-a', API_KEY);

      expect(outcome.delivered).toBe(true);
      expect(httpDeliveryService.resend).toHaveBeenCalledTimes(1);
      expect(httpDeliveryService.resend).toHaveBeenCalledWith(expect.anything(), undefined);
      expect(auditService.logWebhookResend).toHaveBeenCalledTimes(1);
      expect(auditService.logWebhookResend).toHaveBeenCalledWith(expect.anything(), {
        actor: API_KEY,
        outboxId: 'a',
        metadata: {
          eventId: 'event-a',
          eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
          onboardingId: 'onboarding-a',
          delivered: true,
        },
      });
    });

    it('refuses an unsent notification while no address is set: no claim, delivery or audit', async () => {
      const { service, httpDeliveryService, auditService, organizationSettingsService } = createSut(
        [unsentEntry('a')],
      );

      await expect(service.resend(ORG, 'event-a', OPERATOR)).rejects.toBeInstanceOf(
        NotificationAddressNotSetException,
      );
      expect(organizationSettingsService.findGeneralNotificationUrl).toHaveBeenCalledWith(
        expect.anything(),
        ORG,
      );
      expect(httpDeliveryService.resend).not.toHaveBeenCalled();
      expect(auditService.logWebhookResend).not.toHaveBeenCalled();
    });

    it('resends an unsent notification to the current address and audits it with the business id', async () => {
      const { service, httpDeliveryService, auditService } = createSut(
        [unsentEntry('a')],
        GENERAL_URL,
      );

      await service.resend(ORG, 'event-a', OPERATOR);

      expect(httpDeliveryService.resend).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a' }),
        GENERAL_URL,
      );
      expect(auditService.logWebhookResend).toHaveBeenCalledWith(expect.anything(), {
        actor: OPERATOR,
        outboxId: 'a',
        metadata: {
          eventId: 'event-a',
          eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
          businessId: 'business-a',
          delivered: true,
        },
      });
    });

    it('does not look up the address for a notification that has an endpoint', async () => {
      const { service, organizationSettingsService } = createSut([entry('a')], GENERAL_URL);

      await service.resend(ORG, 'event-a', OPERATOR);

      expect(organizationSettingsService.findGeneralNotificationUrl).not.toHaveBeenCalled();
    });

    it('audits a failed attempt with delivered false and the operator actor', async () => {
      const { service, httpDeliveryService, auditService } = createSut([entry('a')]);
      httpDeliveryService.resend.mockImplementation(async (row) => ({
        delivered: false,
        entry: row,
      }));

      const outcome = await service.resend(ORG, 'event-a', OPERATOR);

      expect(outcome.delivered).toBe(false);
      expect(auditService.logWebhookResend).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actor: OPERATOR,
          metadata: expect.objectContaining({ delivered: false }),
        }),
      );
    });

    it("throws not-found for another organization's event and for an unknown or delivered one", async () => {
      const { service, httpDeliveryService, auditService } = createSut([entry('a', OTHER_ORG)]);

      // A delivered row is not `ERROR`, so the repository finds nothing for it, as for an unknown ID.
      await expect(service.resend(ORG, 'event-a', OPERATOR)).rejects.toBeInstanceOf(
        UndeliveredNotificationNotFoundException,
      );
      await expect(service.resend(ORG, 'event-unknown', OPERATOR)).rejects.toBeInstanceOf(
        UndeliveredNotificationNotFoundException,
      );
      expect(httpDeliveryService.resend).not.toHaveBeenCalled();
      expect(auditService.logWebhookResend).not.toHaveBeenCalled();
    });

    it('throws not-found and writes no audit row when the claim is lost', async () => {
      const { service, httpDeliveryService, auditService } = createSut([entry('a')]);
      httpDeliveryService.resend.mockResolvedValue(null);

      await expect(service.resend(ORG, 'event-a', OPERATOR)).rejects.toBeInstanceOf(
        UndeliveredNotificationNotFoundException,
      );
      expect(auditService.logWebhookResend).not.toHaveBeenCalled();
    });
  });

  describe('resendAll', () => {
    it('counts attempts, deliveries and the rows still undelivered, auditing each as bulk', async () => {
      const rows = [entry('a'), entry('b'), entry('c'), entry('d', OTHER_ORG)];
      const { service, httpDeliveryService, auditService } = createSut(rows);
      httpDeliveryService.resend.mockImplementation(async (row) =>
        row.id === 'b' ? null : { delivered: row.id === 'a', entry: row },
      );

      const result = await service.resendAll(ORG, OPERATOR);

      expect(result.attempted).toBe(2);
      expect(result.delivered).toBe(1);
      expect(result.stillUndelivered.map((row) => row.id)).toEqual(['c']);
      expect(httpDeliveryService.resend).toHaveBeenCalledTimes(3);
      expect(auditService.logWebhookResend).toHaveBeenCalledTimes(2);
      expect(auditService.logWebhookResend).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actor: OPERATOR,
          metadata: expect.objectContaining({ bulk: true }),
        }),
      );
    });

    it('resends only the RESEND_ALL_LIMIT least recently attempted, leaving the rest for the next run', async () => {
      const rows = Array.from({ length: RESEND_ALL_LIMIT + 1 }, (_, index) => entry(String(index)));
      const { service, webhookRepository, httpDeliveryService, manager } = createSut(rows);

      const result = await service.resendAll(ORG, OPERATOR);

      expect(webhookRepository.findUndeliveredPage).toHaveBeenCalledTimes(1);
      expect(webhookRepository.findUndeliveredPage).toHaveBeenCalledWith(
        manager,
        ORG,
        { page: 1, limit: RESEND_ALL_LIMIT },
        { oldestAttemptFirst: true, withEndpointOnly: true },
      );
      expect(result.attempted).toBe(RESEND_ALL_LIMIT);
      expect(httpDeliveryService.resend).toHaveBeenCalledTimes(RESEND_ALL_LIMIT);
      expect(httpDeliveryService.resend).not.toHaveBeenCalledWith(
        rows[RESEND_ALL_LIMIT],
        undefined,
      );
    });

    it('selects oldest attempt first without the endpoint filter once an address is set', async () => {
      const { service, webhookRepository, manager } = createSut(
        [entry('a')],
        'https://general.example/hook',
      );

      await service.resendAll(ORG, OPERATOR);

      expect(webhookRepository.findUndeliveredPage).toHaveBeenCalledWith(
        manager,
        ORG,
        { page: 1, limit: RESEND_ALL_LIMIT },
        { oldestAttemptFirst: true },
      );
    });

    it('leaves unsent notifications out while no address is set', async () => {
      const { service, httpDeliveryService } = createSut([entry('a'), unsentEntry('b')]);

      const result = await service.resendAll(ORG, OPERATOR);

      expect(result.attempted).toBe(1);
      expect(httpDeliveryService.resend).toHaveBeenCalledTimes(1);
      expect(httpDeliveryService.resend).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: 'b' }),
        expect.anything(),
      );
    });

    it('resends unsent notifications with the rest once an address is set', async () => {
      const { service, httpDeliveryService } = createSut(
        [entry('a'), unsentEntry('b')],
        GENERAL_URL,
      );

      const result = await service.resendAll(ORG, OPERATOR);

      expect(result.attempted).toBe(2);
      expect(httpDeliveryService.resend).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'b' }),
        GENERAL_URL,
      );
    });

    it('answers zeros when nothing is undelivered', async () => {
      const { service } = createSut([]);

      await expect(service.resendAll(ORG, OPERATOR)).resolves.toEqual({
        attempted: 0,
        delivered: 0,
        stillUndelivered: [],
      });
    });
  });
});
