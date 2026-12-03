import type { CompiledWorkflowStep } from '../../workflow-contract';
import { asConfigObject } from '../step-config.utils';
import {
  compileSingleOutcomeStep,
  SINGLE_OUTCOME_PORTS,
  SINGLE_STEP_KEYS,
} from '../step-compile.utils';
import type {
  JsonSchemaFragment,
  StepFieldMap,
  StepPublication,
  WorkflowStepCompilationContext,
  WorkflowStepPort,
  WorkflowStepTypeDefinition,
} from '../step-type.port';

type CreateCustomerStepConfig = { acceptExisting?: boolean };

/**
 * Where the onboarding's customer is created. The step collects nothing and calls nothing: it
 * publishes that it creates the customer, the compiler turns that into the root `customer`
 * declaration, and the engine creates the customer when a submit at this step is accepted.
 */
export const createCustomerStepTypeDefinition = {
  type: 'create-customer',
  category: 'integrate',
  buildConfigSchema(): JsonSchemaFragment {
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        acceptExisting: { type: 'boolean', description: 'Also accept an existing customer' },
      },
    };
  },
  parseConfig(config, fail): CreateCustomerStepConfig {
    const object = asConfigObject(config, fail);

    if (object.acceptExisting !== undefined && typeof object.acceptExisting !== 'boolean') {
      fail('INVALID_VALUE');
    }

    return object.acceptExisting === undefined
      ? {}
      : { acceptExisting: object.acceptExisting as boolean };
  },
  publish(config): StepPublication {
    return config.acceptExisting === true
      ? { createsCustomer: true, acceptsExistingCustomer: true }
      : { createsCustomer: true };
  },
  listPorts(): readonly WorkflowStepPort[] {
    return SINGLE_OUTCOME_PORTS;
  },
  listSubStepKeys(): readonly (string | null)[] {
    return SINGLE_STEP_KEYS;
  },
  buildFields(): StepFieldMap {
    return {};
  },
  compile(
    context: WorkflowStepCompilationContext<CreateCustomerStepConfig>,
  ): CompiledWorkflowStep[] {
    return compileSingleOutcomeStep(context);
  },
} as const satisfies WorkflowStepTypeDefinition<CreateCustomerStepConfig>;
