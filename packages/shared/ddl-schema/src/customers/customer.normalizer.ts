import { isPlainObject } from '../value-guards';
import {
  CUSTOMER_MODE,
  type CompiledWorkflowDefinition,
  type NormalizedWorkflowStep,
  type WorkflowCustomerDeclaration,
} from '../workflow-contract';
import { failWorkflow } from '../workflow-invalid.error';

/**
 * Normalizes a workflow's root `customer`: how it obtains the customer an onboarding belongs to.
 * `creates` and `either` carry a `step` naming a step of this workflow — the one whose accepted
 * submit creates the customer; `requires-existing` carries none.
 */
export const normalizeWorkflowCustomer = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
): WorkflowCustomerDeclaration | undefined => {
  if (definition.customer === undefined) {
    return undefined;
  }

  const customer: unknown = definition.customer;

  if (!isPlainObject(customer)) {
    failWorkflow('INVALID_SHAPE', 'customer');
  }

  const { mode, step } = customer as Record<string, unknown>;

  if (mode === CUSTOMER_MODE.requiresExisting) {
    if (step !== undefined) {
      failWorkflow('INVALID_VALUE', 'customer.step');
    }

    return { mode: CUSTOMER_MODE.requiresExisting };
  }

  if (mode !== CUSTOMER_MODE.creates && mode !== CUSTOMER_MODE.either) {
    failWorkflow('INVALID_VALUE', 'customer.mode');
  }

  if (typeof step !== 'string') {
    failWorkflow('INVALID_VALUE', 'customer.step');
  }

  if (stepsByName[step as string] === undefined) {
    failWorkflow('UNKNOWN_TARGET', 'customer.step');
  }

  return {
    mode: mode as typeof CUSTOMER_MODE.creates | typeof CUSTOMER_MODE.either,
    step: step as string,
  };
};
