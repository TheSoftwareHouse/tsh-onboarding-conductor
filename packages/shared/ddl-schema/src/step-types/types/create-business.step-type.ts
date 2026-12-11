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

type CreateBusinessStepConfig = Record<string, never>;

/**
 * Where the onboarding's business is created. The step collects nothing and calls nothing: it
 * publishes that it creates the business, the compiler turns that into the root `business`
 * declaration, and the engine creates the business when a submit at this step is accepted.
 */
export const createBusinessStepTypeDefinition = {
  type: 'create-business',
  category: 'integrate',
  buildConfigSchema(): JsonSchemaFragment {
    return { type: 'object', additionalProperties: false, properties: {} };
  },
  parseConfig(config, fail): CreateBusinessStepConfig {
    if (Object.keys(asConfigObject(config, fail)).length > 0) {
      fail('INVALID_VALUE');
    }

    return {};
  },
  publish(): StepPublication {
    return { createsBusiness: true };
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
    context: WorkflowStepCompilationContext<CreateBusinessStepConfig>,
  ): CompiledWorkflowStep[] {
    return compileSingleOutcomeStep(context);
  },
} as const satisfies WorkflowStepTypeDefinition<CreateBusinessStepConfig>;
