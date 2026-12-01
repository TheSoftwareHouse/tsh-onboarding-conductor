import type { CompiledWorkflowDefinition, NormalizedWorkflowStep } from '../workflow-contract';
import { WorkflowInvalidError } from '../workflow-invalid.error';
import { normalizeWorkflowCustomer } from './customer.normalizer';

const expectReason = (fn: () => unknown, reason: string): void => {
  try {
    fn();
    throw new Error('Expected normalization to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowInvalidError);
    expect(error).toMatchObject({ reason });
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

const buildDefinition = (customer?: unknown): CompiledWorkflowDefinition =>
  ({
    id: 'customer-workflow',
    version: 1,
    steps: [],
    ...(customer === undefined ? {} : { customer }),
  }) as CompiledWorkflowDefinition;

describe('normalizeWorkflowCustomer', () => {
  it('normalizes a workflow declaring no customer to undefined', () => {
    expect(normalizeWorkflowCustomer(buildDefinition(), stepsByName)).toBeUndefined();
  });

  it('normalizes a declaration naming an existing step', () => {
    const definition = buildDefinition({ mode: 'creates', step: 'register' });

    expect(normalizeWorkflowCustomer(definition, stepsByName)).toEqual({
      mode: 'creates',
      step: 'register',
    });
  });

  it('rejects a step the workflow does not have', () => {
    const definition = buildDefinition({ mode: 'creates', step: 'missing' });

    expectReason(() => normalizeWorkflowCustomer(definition, stepsByName), 'UNKNOWN_TARGET');
  });

  it('normalizes an either declaration naming an existing step', () => {
    const definition = buildDefinition({ mode: 'either', step: 'register' });

    expect(normalizeWorkflowCustomer(definition, stepsByName)).toEqual({
      mode: 'either',
      step: 'register',
    });
  });

  it('normalizes requires-existing without a step', () => {
    const definition = buildDefinition({ mode: 'requires-existing' });

    expect(normalizeWorkflowCustomer(definition, stepsByName)).toEqual({
      mode: 'requires-existing',
    });
  });

  it('rejects requires-existing with a step', () => {
    const definition = buildDefinition({ mode: 'requires-existing', step: 'register' });

    expectReason(() => normalizeWorkflowCustomer(definition, stepsByName), 'INVALID_VALUE');
  });

  it.each(['creates', 'either'])('rejects %s without a step', (mode) => {
    expectReason(
      () => normalizeWorkflowCustomer(buildDefinition({ mode }), stepsByName),
      'INVALID_VALUE',
    );
  });

  it('rejects a mode the engine does not implement', () => {
    const definition = buildDefinition({ mode: 'sometimes', step: 'register' });

    expectReason(() => normalizeWorkflowCustomer(definition, stepsByName), 'INVALID_VALUE');
  });

  it('rejects a declaration that is not an object', () => {
    expectReason(
      () => normalizeWorkflowCustomer(buildDefinition('register'), stepsByName),
      'INVALID_SHAPE',
    );
  });
});
