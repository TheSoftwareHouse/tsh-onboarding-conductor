import { WorkflowWebhookEventType, type WorkflowStatus } from '@tsh/ddl-schema';

export const WebhookEventType = {
  ONBOARDING_STATE_CHANGED: WorkflowWebhookEventType.ONBOARDING_STATE_CHANGED,
  /** Engine-local, not a workflow event: sent to the organization's general notification address. */
  BUSINESS_STAKEHOLDERS_UPDATED: 'business.stakeholders_updated',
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

/** The general event sent when a business's stakeholders change; Story 10.5 may add fields. */
export interface BusinessStakeholdersUpdatedPayload {
  version: 1;
  event: {
    id: string;
    type: typeof WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED;
    occurredAt: string;
  };
  business: { id: string };
}

/** Discriminated on `event.type`; every outbox row holds exactly one of these arms. */
export type WebhookEventPayload =
  OnboardingStateChangedPayload | BusinessStakeholdersUpdatedPayload;

export function isBusinessEventPayload(
  payload: WebhookEventPayload,
): payload is BusinessStakeholdersUpdatedPayload {
  return payload.event.type === WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED;
}

/** The business a business event is about; `undefined` for an onboarding event. */
export function findBusinessId(payload: WebhookEventPayload): string | undefined {
  return isBusinessEventPayload(payload) ? payload.business.id : undefined;
}

export interface CreateOnboardingStateChangedPayloadInput {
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

export interface CreateBusinessStakeholdersUpdatedPayloadInput {
  eventId: string;
  eventType: typeof WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED;
  occurredAt: Date;
  business: { id: string };
}

export type CreateWebhookEventPayloadInput =
  CreateOnboardingStateChangedPayloadInput | CreateBusinessStakeholdersUpdatedPayloadInput;

export function createWebhookEventPayload(
  input: CreateOnboardingStateChangedPayloadInput,
): OnboardingStateChangedPayload;
export function createWebhookEventPayload(
  input: CreateBusinessStakeholdersUpdatedPayloadInput,
): BusinessStakeholdersUpdatedPayload;
export function createWebhookEventPayload(
  input: CreateWebhookEventPayloadInput,
): WebhookEventPayload;
export function createWebhookEventPayload(
  input: CreateWebhookEventPayloadInput,
): WebhookEventPayload {
  if (input.eventType === WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED) {
    return {
      version: 1,
      event: {
        id: input.eventId,
        type: input.eventType,
        occurredAt: input.occurredAt.toISOString(),
      },
      business: { id: input.business.id },
    };
  }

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
}
