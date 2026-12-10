import type { CompiledWorkflowDefinition, NormalizedWorkflowStep } from '../workflow-contract';
import { WorkflowInvalidError } from '../workflow-invalid.error';
import { normalizeWorkflowBusiness } from './business.normalizer';

const expectFailure = (fn: () => unknown, reason: string, path: string): void => {
  try {
    fn();
    throw new Error('Expected normalization to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowInvalidError);
    expect(error).toMatchObject({ reason, path });
  }
};

const register: NormalizedWorkflowStep = {
  name: 'register',
  status: 'awaiting_user',
  data: {},
  connectors: [],
  transitions: [],
  terminal: false,
  scoring: [],
};

const stepsByName = { register };

const buildDefinition = (business?: unknown): CompiledWorkflowDefinition =>
  ({
    id: 'business-workflow',
    version: 1,
    steps: [],
    ...(business === undefined ? {} : { business }),
  }) as CompiledWorkflowDefinition;

describe('normalizeWorkflowBusiness', () => {
  it('normalizes a workflow declaring no business to undefined', () => {
    expect(normalizeWorkflowBusiness(buildDefinition(), stepsByName)).toBeUndefined();
  });

  it('normalizes a declaration naming an existing step', () => {
    const definition = buildDefinition({ mode: 'creates', step: 'register' });

    expect(normalizeWorkflowBusiness(definition, stepsByName)).toEqual({
      mode: 'creates',
      step: 'register',
    });
  });

  it('rejects a declaration that is not an object', () => {
    expectFailure(
      () => normalizeWorkflowBusiness(buildDefinition('creates'), stepsByName),
      'INVALID_SHAPE',
      'business',
    );
  });

  it.each(['either', 'requires-existing', 'other', undefined])('rejects the mode %s', (mode) => {
    expectFailure(
      () => normalizeWorkflowBusiness(buildDefinition({ mode, step: 'register' }), stepsByName),
      'INVALID_VALUE',
      'business.mode',
    );
  });

  it.each([undefined, '', 7])('rejects the step %s', (step) => {
    expectFailure(
      () => normalizeWorkflowBusiness(buildDefinition({ mode: 'creates', step }), stepsByName),
      'INVALID_VALUE',
      'business.step',
    );
  });

  it('rejects a step the workflow does not have', () => {
    expectFailure(
      () =>
        normalizeWorkflowBusiness(
          buildDefinition({ mode: 'creates', step: 'missing' }),
          stepsByName,
        ),
      'UNKNOWN_TARGET',
      'business.step',
    );
  });
});
