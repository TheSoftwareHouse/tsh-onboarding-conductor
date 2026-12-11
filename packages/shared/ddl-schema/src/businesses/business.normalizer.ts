import { isPlainObject } from '../value-guards';
import {
  BUSINESS_MODE,
  type CompiledWorkflowDefinition,
  type NormalizedWorkflowStep,
  type WorkflowBusinessDeclaration,
} from '../workflow-contract';
import { failWorkflow } from '../workflow-invalid.error';

/**
 * Normalizes a workflow's root `business`: the step whose accepted submit creates the business an
 * onboarding belongs to. `creates` is the only mode, and it always names a step of this workflow.
 */
export const normalizeWorkflowBusiness = (
  definition: CompiledWorkflowDefinition,
  stepsByName: Readonly<Record<string, NormalizedWorkflowStep>>,
): WorkflowBusinessDeclaration | undefined => {
  if (definition.business === undefined) {
    return undefined;
  }

  const business: unknown = definition.business;

  if (!isPlainObject(business)) {
    failWorkflow('INVALID_SHAPE', 'business');
  }

  const { mode, step } = business as Record<string, unknown>;

  if (mode !== BUSINESS_MODE.creates) {
    failWorkflow('INVALID_VALUE', 'business.mode');
  }

  if (typeof step !== 'string' || step.length === 0) {
    failWorkflow('INVALID_VALUE', 'business.step');
  }

  if (stepsByName[step as string] === undefined) {
    failWorkflow('UNKNOWN_TARGET', 'business.step');
  }

  return { mode: BUSINESS_MODE.creates, step: step as string };
};
