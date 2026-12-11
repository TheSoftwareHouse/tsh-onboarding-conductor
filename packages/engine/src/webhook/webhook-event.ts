import { WorkflowWebhookEventType, type WorkflowStatus } from '@tsh/ddl-schema';

export const WebhookEventType = {
  ONBOARDING_STATE_CHANGED: WorkflowWebhookEventType.ONBOARDING_STATE_CHANGED,
} as const;

export type WebhookEventType = (typeof WebhookEventType)[keyof typeof WebhookEventType];

export const WEBHOOK_EVENT_TYPES = Object.values(WebhookEventType);

/**
 * The lifecycle event. Its fields are the client-facing contract already delivered to every
 * declared notify webhook, so they are fixed — a change here is a breaking change to consumers.
 */
export interface OnboardingStateChangedPayload {
  version: 1;
  event: {
    id: string;
    type: typeof WebhookEventType.ONBOARDING_STATE_CHANGED;
    occurredAt: string;
  };
  onboarding: {
    id: string;
    workflowId: string;
    workflowVersion: number;
    status: WorkflowStatus;
    currentStep: string | null;
    completedAt: string | null;
  };
}

/** Discriminated on `event.type`; every outbox row holds exactly one of these arms. */
export type WebhookEventPayload = OnboardingStateChangedPayload;

export interface CreateWebhookEventPayloadInput {
  eventId: string;
  eventType: typeof WebhookEventType.ONBOARDING_STATE_CHANGED;
  occurredAt: Date;
  onboarding: {
    id: string;
    workflowId: string;
    workflowVersion: number;
    status: WorkflowStatus;
    currentStep: string | null;
    completedAt: Date | null;
  };
}

export const createWebhookEventPayload = (
  input: CreateWebhookEventPayloadInput,
): OnboardingStateChangedPayload => {
  return {
    version: 1,
    event: {
      id: input.eventId,
      type: input.eventType,
      occurredAt: input.occurredAt.toISOString(),
    },
    onboarding: {
      id: input.onboarding.id,
      workflowId: input.onboarding.workflowId,
      workflowVersion: input.onboarding.workflowVersion,
      status: input.onboarding.status,
      currentStep: input.onboarding.currentStep,
      completedAt: input.onboarding.completedAt?.toISOString() ?? null,
    },
  };
};
