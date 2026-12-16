import {
  CUSTOMER_CONDITION_AGREEMENT_ACCEPTED,
  CUSTOMER_CONDITION_DOCUMENT_EXPIRY,
  type CustomerEssentials,
} from './customers/customer-essentials';

export type WorkflowConditionScalar = string | number | boolean | null;

export type RawWorkflowCondition =
  | { all: readonly RawWorkflowCondition[] }
  | { any: readonly RawWorkflowCondition[] }
  | { not: RawWorkflowCondition }
  | { score: string; gte: number }
  | { score: string; gt: number }
  | { score: string; lte: number }
  | { score: string; lt: number }
  | { field: string; equals: WorkflowConditionScalar }
  | { field: string; in: readonly WorkflowConditionScalar[] }
  | { field: string; isSet: boolean }
  | { customer: 'documentExpiry'; isSet: boolean }
  | { customer: 'documentValidDays'; gte: number }
  | { customer: 'documentValidDays'; gt: number }
  | { customer: 'documentValidDays'; lte: number }
  | { customer: 'documentValidDays'; lt: number }
  | { customer: 'agreementAccepted'; key: string };

export type NormalizedWorkflowCondition =
  | { all: readonly NormalizedWorkflowCondition[] }
  | { any: readonly NormalizedWorkflowCondition[] }
  | { not: NormalizedWorkflowCondition }
  | { score: string; gte: number }
  | { score: string; gt: number }
  | { score: string; lte: number }
  | { score: string; lt: number }
  | { field: string; equals: WorkflowConditionScalar }
  | { field: string; in: readonly WorkflowConditionScalar[] }
  | { field: string; isSet: boolean }
  | { customer: 'documentExpiry'; isSet: boolean }
  | { customer: 'documentValidDays'; gte: number }
  | { customer: 'documentValidDays'; gt: number }
  | { customer: 'documentValidDays'; lte: number }
  | { customer: 'documentValidDays'; lt: number }
  | { customer: 'agreementAccepted'; key: string };

const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MILLISECONDS_PER_DAY =
  MILLISECONDS_PER_SECOND * SECONDS_PER_MINUTE * MINUTES_PER_HOUR * HOURS_PER_DAY;

export type WorkflowConditionContext = Record<string, unknown>;

export function evaluateCondition(
  condition: RawWorkflowCondition | NormalizedWorkflowCondition | undefined,
  context: WorkflowConditionContext | undefined,
  scores?: Readonly<Record<string, number>>,
  customer?: CustomerEssentials | null,
  now: Date = new Date(),
): boolean {
  if (condition == null) {
    return true;
  }

  if ('all' in condition) {
    return condition.all.every((childCondition) =>
      evaluateCondition(childCondition, context, scores, customer, now),
    );
  }

  if ('any' in condition) {
    return condition.any.some((childCondition) =>
      evaluateCondition(childCondition, context, scores, customer, now),
    );
  }

  if ('not' in condition) {
    return !evaluateCondition(condition.not, context, scores, customer, now);
  }

  if ('score' in condition) {
    if (scores == null || !Object.prototype.hasOwnProperty.call(scores, condition.score)) {
      return false;
    }

    const value = scores[condition.score];

    if ('gte' in condition) {
      return value >= condition.gte;
    }

    if ('gt' in condition) {
      return value > condition.gt;
    }

    if ('lte' in condition) {
      return value <= condition.lte;
    }

    if ('lt' in condition) {
      return value < condition.lt;
    }

    return false;
  }

  if ('customer' in condition) {
    return evaluateCustomerLeaf(condition, customer, now);
  }

  if ('equals' in condition) {
    return (
      hasOwnProperty(context, condition.field) &&
      Object.is(getContextValue(context, condition.field), condition.equals)
    );
  }

  if ('in' in condition) {
    if (!hasOwnProperty(context, condition.field)) {
      return false;
    }

    const value = getContextValue(context, condition.field);
    return condition.in.some((literal) => Object.is(value, literal));
  }

  if ('isSet' in condition) {
    return condition.isSet
      ? hasOwnProperty(context, condition.field)
      : !hasOwnProperty(context, condition.field);
  }

  return false;
}

type CustomerLeaf = Extract<
  RawWorkflowCondition | NormalizedWorkflowCondition,
  { customer: string }
>;

function evaluateCustomerLeaf(
  leaf: CustomerLeaf,
  customer: CustomerEssentials | null | undefined,
  now: Date,
): boolean {
  if (leaf.customer === CUSTOMER_CONDITION_DOCUMENT_EXPIRY) {
    return leaf.isSet === (customer?.documentExpiry != null);
  }

  if (customer == null) {
    return false;
  }

  if (leaf.customer === CUSTOMER_CONDITION_AGREEMENT_ACCEPTED) {
    return customer.acceptedAgreementKeys.includes(leaf.key);
  }

  const expiry = customer.documentExpiry;
  if (expiry == null) {
    return false;
  }

  const isUpperBound = 'lte' in leaf || 'lt' in leaf;
  if ('termless' in expiry) {
    return !isUpperBound;
  }

  const validDays = wholeDaysUntil(expiry.expiresAt, now);
  if (Number.isNaN(validDays)) {
    return false;
  }

  if ('gte' in leaf) {
    return validDays >= leaf.gte;
  }

  if ('gt' in leaf) {
    return validDays > leaf.gt;
  }

  if ('lte' in leaf) {
    return validDays <= leaf.lte;
  }

  return validDays < leaf.lt;
}

/** Whole days from the UTC date of `now` to the `YYYY-MM-DD` date; NaN when it is not a date. */
function wholeDaysUntil(expiresAt: string, now: Date): number {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.floor((Date.parse(`${expiresAt}T00:00:00Z`) - today) / MILLISECONDS_PER_DAY);
}

export function collectConditionReferences(
  condition: RawWorkflowCondition | NormalizedWorkflowCondition | undefined,
): readonly string[] {
  const references = new Set<string>();
  visitCondition(condition, references);
  return Array.from(references);
}

function visitCondition(
  condition: RawWorkflowCondition | NormalizedWorkflowCondition | undefined,
  references: Set<string>,
): void {
  if (condition == null) {
    return;
  }

  if ('all' in condition) {
    for (const childCondition of condition.all) {
      visitCondition(childCondition, references);
    }
    return;
  }

  if ('any' in condition) {
    for (const childCondition of condition.any) {
      visitCondition(childCondition, references);
    }
    return;
  }

  if ('not' in condition) {
    visitCondition(condition.not, references);
    return;
  }

  if ('field' in condition) {
    references.add(condition.field);
  }
}

function getContextValue(context: WorkflowConditionContext | undefined, field: string): unknown {
  return context?.[field];
}

function hasOwnProperty(context: WorkflowConditionContext | undefined, field: string): boolean {
  return context != null && Object.prototype.hasOwnProperty.call(context, field);
}
