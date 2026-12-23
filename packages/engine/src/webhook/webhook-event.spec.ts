import {
  createWebhookEventPayload,
  findBusinessId,
  isBusinessEventPayload,
  WEBHOOK_EVENT_TYPES,
  WebhookEventType,
} from './webhook-event';

describe('createWebhookEventPayload', () => {
  const occurredAt = new Date('2026-12-23T10:00:00.000Z');

  it('builds the onboarding state changed payload', () => {
    const payload = createWebhookEventPayload({
      eventId: 'event-1',
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      occurredAt,
      onboarding: {
        id: 'onboarding-1',
        workflowId: 'workflow-1',
        workflowVersion: 2,
        status: 'awaiting_user',
        currentStep: 'step-1',
        completedAt: null,
      },
    });

    expect(payload).toEqual({
      version: 1,
      event: {
        id: 'event-1',
        type: 'onboarding.state_changed',
        occurredAt: occurredAt.toISOString(),
      },
      onboarding: {
        id: 'onboarding-1',
        workflowId: 'workflow-1',
        workflowVersion: 2,
        status: 'awaiting_user',
        currentStep: 'step-1',
        completedAt: null,
      },
    });
  });

  it('builds a business.stakeholders_updated payload with business.id and no onboarding', () => {
    const payload = createWebhookEventPayload({
      eventId: 'event-2',
      eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
      occurredAt,
      business: { id: 'business-1' },
    });

    expect(payload).toEqual({
      version: 1,
      event: {
        id: 'event-2',
        type: 'business.stakeholders_updated',
        occurredAt: occurredAt.toISOString(),
      },
      business: { id: 'business-1' },
    });
    expect(payload).not.toHaveProperty('onboarding');
  });

  it('lists the business event among the event types', () => {
    expect(WEBHOOK_EVENT_TYPES).toContain('business.stakeholders_updated');
  });

  it('tells a business event from an onboarding event and finds only the business id', () => {
    const business = createWebhookEventPayload({
      eventId: 'event-3',
      eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
      occurredAt,
      business: { id: 'business-1' },
    });
    const onboarding = createWebhookEventPayload({
      eventId: 'event-4',
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      occurredAt,
      onboarding: {
        id: 'onboarding-1',
        workflowId: 'workflow-1',
        workflowVersion: 1,
        status: 'awaiting_user',
        currentStep: null,
        completedAt: null,
      },
    });

    expect(isBusinessEventPayload(business)).toBe(true);
    expect(isBusinessEventPayload(onboarding)).toBe(false);
    expect(findBusinessId(business)).toBe('business-1');
    expect(findBusinessId(onboarding)).toBeUndefined();
  });
});
