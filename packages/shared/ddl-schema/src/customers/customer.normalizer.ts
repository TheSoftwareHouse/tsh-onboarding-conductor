import { isPlainObject } from '../value-guards';
import {
  CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE,
  CUSTOMER_MODE,
  type CompiledWorkflowDefinition,
  type NormalizedWorkflowStep,
  type WorkflowCustomerDeclaration,
  type WorkflowLocalRecordDeclaration,
} from '../workflow-contract';
import { buildGuaranteedPredecessorsByStepName } from '../transitions/step-graph';
import { failWorkflow } from '../workflow-invalid.error';

const carriesCustomerDataDelivery = (step: NormalizedWorkflowStep): boolean =>
  step.connectors.some(
    (connector) =>
      connector.type === CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE ||
      connector.fallbacks.some(
        (fallback) => fallback.type === CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE,
      ),
  );

/**
 * A step carrying a `customer_data_delivery` connector, primary or fallback, sends a customer's
 * data, so a customer must exist when it runs: either the workflow requires an existing one, or the
 * declared customer step strictly dominates the sending step. Keyed on the connector type, never on
 * the step type, so any step type that binds such a connector is held to it.
 */
const assertCustomerExistsBeforeDelivery = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
  initial: string,
  customer: WorkflowCustomerDeclaration | undefined,
): void => {
  if (customer?.mode === CUSTOMER_MODE.requiresExisting) {
    return;
  }

  let guaranteedPredecessorsByStepName: Record<string, ReadonlySet<string>> | undefined;

  for (const [index, rawStep] of definition.steps.entries()) {
    const step = stepsByName[rawStep.name];
    if (step === undefined || !carriesCustomerDataDelivery(step)) {
      continue;
    }

    guaranteedPredecessorsByStepName ??= buildGuaranteedPredecessorsByStepName(
      definition.steps,
      initial,
    );

    if (
      customer?.step === undefined ||
      !guaranteedPredecessorsByStepName[step.name]?.has(customer.step)
    ) {
      failWorkflow('INVALID_VALUE', `steps[${index}]`);
    }
  }
};

/**
 * Normalizes a workflow's root `customer`: how it obtains the customer an onboarding belongs to.
 * `creates` and `either` carry a `step` naming a step of this workflow — the one whose accepted
 * submit creates the customer; `requires-existing` carries none.
 */
export const normalizeWorkflowCustomer = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
  initial: string,
): WorkflowCustomerDeclaration | undefined => {
  const customer = normalizeCustomerDeclaration(definition, stepsByName);

  assertCustomerExistsBeforeDelivery(definition, stepsByName, initial, customer);

  return customer;
};

const normalizeCustomerDeclaration = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
): WorkflowCustomerDeclaration | undefined => {
  if (definition.customer === undefined) {
    return undefined;
  }

  const declaration: unknown = definition.customer;

  if (!isPlainObject(declaration)) {
    failWorkflow('INVALID_SHAPE', 'customer');
  }

  const { mode, step } = declaration as Record<string, unknown>;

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

/**
 * Normalizes the root `localRecords`: each entry names a step that sends the customer's data, so it
 * must carry a `customer_data_delivery` connector, and a step is named once.
 */
export const normalizeWorkflowLocalRecords = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
): readonly WorkflowLocalRecordDeclaration[] => {
  const seen = new Set<string>();

  return (definition.localRecords ?? []).map(({ step, localRecord }, index) => {
    const path = `localRecords[${index}].step`;
    const normalized = Object.prototype.hasOwnProperty.call(stepsByName, step)
      ? stepsByName[step]
      : undefined;

    if (normalized === undefined) {
      return failWorkflow('UNKNOWN_TARGET', path);
    }

    if (!carriesCustomerDataDelivery(normalized)) {
      return failWorkflow('INVALID_VALUE', path);
    }

    if (seen.has(step)) {
      failWorkflow('INVALID_VALUE', path);
    }

    seen.add(step);

    return { step, localRecord };
  });
};
