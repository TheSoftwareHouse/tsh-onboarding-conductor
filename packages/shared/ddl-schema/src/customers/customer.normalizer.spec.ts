import type { CompiledWorkflowDefinition, NormalizedWorkflowStep } from '../workflow-contract';
import { WorkflowInvalidError } from '../workflow-invalid.error';
import { normalizeWorkflowCustomer, normalizeWorkflowLocalRecords } from './customer.normalizer';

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

const deliveryConnector = (type = 'customer_data_delivery') => ({
  name: 'send',
  id: 'http_customer_data',
  type,
  fallbacks: [],
});

const buildStep = (
  name: string,
  targets: readonly string[],
  connectors: readonly unknown[] = [],
): NormalizedWorkflowStep =>
  ({
    ...register,
    name,
    connectors,
    transitions: targets.map((target) => ({ target })),
  }) as unknown as NormalizedWorkflowStep;

const buildGraph = (
  steps: readonly NormalizedWorkflowStep[],
  customer?: unknown,
): {
  definition: CompiledWorkflowDefinition;
  steps: Record<string, NormalizedWorkflowStep>;
} => ({
  definition: { ...buildDefinition(customer), steps } as unknown as CompiledWorkflowDefinition,
  steps: Object.fromEntries(steps.map((step) => [step.name, step])),
});

describe('normalizeWorkflowCustomer', () => {
  it('normalizes a workflow declaring no customer to undefined', () => {
    expect(normalizeWorkflowCustomer(buildDefinition(), stepsByName, 'register')).toBeUndefined();
  });

  it('normalizes a declaration naming an existing step', () => {
    const definition = buildDefinition({ mode: 'creates', step: 'register' });

    expect(normalizeWorkflowCustomer(definition, stepsByName, 'register')).toEqual({
      mode: 'creates',
      step: 'register',
    });
  });

  it('rejects a step the workflow does not have', () => {
    const definition = buildDefinition({ mode: 'creates', step: 'missing' });

    expectReason(
      () => normalizeWorkflowCustomer(definition, stepsByName, 'register'),
      'UNKNOWN_TARGET',
    );
  });

  it('normalizes an either declaration naming an existing step', () => {
    const definition = buildDefinition({ mode: 'either', step: 'register' });

    expect(normalizeWorkflowCustomer(definition, stepsByName, 'register')).toEqual({
      mode: 'either',
      step: 'register',
    });
  });

  it('normalizes requires-existing without a step', () => {
    const definition = buildDefinition({ mode: 'requires-existing' });

    expect(normalizeWorkflowCustomer(definition, stepsByName, 'register')).toEqual({
      mode: 'requires-existing',
    });
  });

  it('rejects requires-existing with a step', () => {
    const definition = buildDefinition({ mode: 'requires-existing', step: 'register' });

    expectReason(
      () => normalizeWorkflowCustomer(definition, stepsByName, 'register'),
      'INVALID_VALUE',
    );
  });

  it.each(['creates', 'either'])('rejects %s without a step', (mode) => {
    expectReason(
      () => normalizeWorkflowCustomer(buildDefinition({ mode }), stepsByName, 'register'),
      'INVALID_VALUE',
    );
  });

  it('rejects a mode the engine does not implement', () => {
    const definition = buildDefinition({ mode: 'sometimes', step: 'register' });

    expectReason(
      () => normalizeWorkflowCustomer(definition, stepsByName, 'register'),
      'INVALID_VALUE',
    );
  });

  it('rejects a declaration that is not an object', () => {
    expectReason(
      () => normalizeWorkflowCustomer(buildDefinition('register'), stepsByName, 'register'),
      'INVALID_SHAPE',
    );
  });
});

describe('normalizeWorkflowCustomer — customer_data_delivery', () => {
  const create = buildStep('create', ['send']);
  const send = buildStep('send', [], [deliveryConnector()]);

  it('rejects a delivery connector when the workflow declares no customer', () => {
    const { definition, steps } = buildGraph([create, send]);

    expectReason(() => normalizeWorkflowCustomer(definition, steps, 'create'), 'INVALID_VALUE');
  });

  it('rejects a delivery step that runs before the create step', () => {
    const { definition, steps } = buildGraph(
      [buildStep('send', ['create'], [deliveryConnector()]), buildStep('create', [])],
      { mode: 'creates', step: 'create' },
    );

    expectReason(() => normalizeWorkflowCustomer(definition, steps, 'send'), 'INVALID_VALUE');
  });

  it('rejects a delivery step on a branch the create step does not dominate', () => {
    const { definition, steps } = buildGraph(
      [
        buildStep('start', ['create', 'send']),
        buildStep('create', ['send']),
        buildStep('send', [], [deliveryConnector()]),
      ],
      { mode: 'creates', step: 'create' },
    );

    expectReason(() => normalizeWorkflowCustomer(definition, steps, 'start'), 'INVALID_VALUE');
  });

  it('rejects a delivery step that is the create step itself', () => {
    const { definition, steps } = buildGraph([buildStep('send', [], [deliveryConnector()])], {
      mode: 'creates',
      step: 'send',
    });

    expectReason(() => normalizeWorkflowCustomer(definition, steps, 'send'), 'INVALID_VALUE');
  });

  it('rejects a delivery connector that is only a fallback', () => {
    const fallbackOnly = buildStep(
      'send',
      [],
      [{ ...deliveryConnector('email'), fallbacks: [deliveryConnector()] }],
    );
    const { definition, steps } = buildGraph([create, fallbackOnly]);

    expectReason(() => normalizeWorkflowCustomer(definition, steps, 'create'), 'INVALID_VALUE');
  });

  it('locates the failure at the sending step', () => {
    const { definition, steps } = buildGraph([create, send]);

    expect(() => normalizeWorkflowCustomer(definition, steps, 'create')).toThrow(
      expect.objectContaining({ path: 'steps[1]' }),
    );
  });

  it('accepts a delivery step the create step strictly dominates', () => {
    const { definition, steps } = buildGraph([create, send], { mode: 'creates', step: 'create' });

    expect(normalizeWorkflowCustomer(definition, steps, 'create')).toEqual({
      mode: 'creates',
      step: 'create',
    });
  });

  it('accepts a delivery step when the workflow requires an existing customer', () => {
    const { definition, steps } = buildGraph([create, send], { mode: 'requires-existing' });

    expect(normalizeWorkflowCustomer(definition, steps, 'create')).toEqual({
      mode: 'requires-existing',
    });
  });

  it('does not hold a step without a delivery connector to the rule', () => {
    const { definition, steps } = buildGraph([
      buildStep('create', ['send']),
      buildStep('send', [], [deliveryConnector('email')]),
    ]);

    expect(normalizeWorkflowCustomer(definition, steps, 'create')).toBeUndefined();
  });
});

describe('normalizeWorkflowLocalRecords', () => {
  const send = buildStep('send', [], [deliveryConnector()]);
  const sendOnly = { send, register };
  const build = (localRecords: unknown): CompiledWorkflowDefinition =>
    ({ ...buildDefinition(), localRecords }) as CompiledWorkflowDefinition;

  it('is empty on a workflow declaring none', () => {
    expect(normalizeWorkflowLocalRecords(buildDefinition(), sendOnly)).toEqual([]);
  });

  it('carries a declaration on a delivery step through', () => {
    const entries = [{ step: 'send', localRecord: 'essentials' }];

    expect(normalizeWorkflowLocalRecords(build(entries), sendOnly)).toEqual(entries);
  });

  it('rejects a step the workflow does not have', () => {
    expectReason(
      () =>
        normalizeWorkflowLocalRecords(build([{ step: 'missing', localRecord: 'full' }]), sendOnly),
      'UNKNOWN_TARGET',
    );
  });

  it('rejects a step with no customer_data_delivery connector', () => {
    expectReason(
      () =>
        normalizeWorkflowLocalRecords(build([{ step: 'register', localRecord: 'full' }]), sendOnly),
      'INVALID_VALUE',
    );
  });

  it('rejects the same step declared twice', () => {
    expectReason(
      () =>
        normalizeWorkflowLocalRecords(
          build([
            { step: 'send', localRecord: 'full' },
            { step: 'send', localRecord: 'essentials' },
          ]),
          sendOnly,
        ),
      'INVALID_VALUE',
    );
  });
});
