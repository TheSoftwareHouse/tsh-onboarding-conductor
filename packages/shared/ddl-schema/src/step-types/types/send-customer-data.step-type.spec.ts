import type { RawWorkflowStep } from '../../workflow-contract';
import { compileWorkflow } from '../workflow.compiler';

const compileSendDefinition = (config: Record<string, unknown>) =>
  compileWorkflow({
    id: 'single',
    version: 1,
    steps: [
      { name: 'send', type: 'send-customer-data', config, edges: { success: 'done' } },
      { name: 'done', type: 'terminal', config: { outcome: 'approved' } },
    ] satisfies RawWorkflowStep[],
  });

const compileSend = (config: Record<string, unknown>) =>
  compileSendDefinition(config).steps.find((step) => step.name === 'send');

describe('send-customer-data', () => {
  it('compiles one step carrying the delivery connector with the author mapping and a success port', () => {
    const step = compileSend({ connector: { fieldMapping: { givenName: 'firstName' } } });

    expect(step?.connectors).toEqual([
      expect.objectContaining({
        name: 'http_customer_data',
        id: 'http_customer_data',
        type: 'customer_data_delivery',
        order: 1,
        fieldMapping: { givenName: 'firstName' },
      }),
    ]);
    expect(step?.transitions).toEqual([{ status: 'success', target: 'done' }]);
  });

  it('passes the connector config to the compiled declaration', () => {
    const step = compileSend({
      connector: { config: { format: 'csv' }, fieldMapping: { givenName: 'firstName' } },
    });

    expect(step?.connectors?.[0]).toEqual(
      expect.objectContaining({
        config: { format: 'csv' },
        fieldMapping: { givenName: 'firstName' },
      }),
    );
  });

  it('passes a fallback entry config to its compiled declaration', () => {
    const step = compileSend({
      connector: {
        fieldMapping: { givenName: 'firstName' },
        fallback: [
          {
            id: 'object_storage_customer_data',
            type: 'customer_data_delivery',
            config: { format: 'json' },
          },
        ],
      },
    });

    expect(step?.connectors?.[0].fallback?.[0]).toEqual(
      expect.objectContaining({ id: 'object_storage_customer_data', config: { format: 'json' } }),
    );
  });

  it('carries no config on the declaration when the author gives none', () => {
    const step = compileSend({ connector: { fieldMapping: { givenName: 'firstName' } } });

    expect(step?.connectors?.[0]).not.toHaveProperty('config');
  });

  it.each([
    ['no fieldMapping', { connector: {} }],
    ['no connector block', {}],
    ['an empty fieldMapping', { connector: { fieldMapping: {} } }],
  ])('refuses a step with %s', (_label, config) => {
    expect(() => compileSend(config)).toThrow('WORKFLOW_INVALID');
  });

  it('refuses a connector of another capability', () => {
    expect(() =>
      compileSend({
        connector: { id: 'sendgrid_email', type: 'email_delivery', fieldMapping: { a: 'b' } },
      }),
    ).toThrow('WORKFLOW_INVALID');
  });

  describe('localRecord', () => {
    const connector = { fieldMapping: { givenName: 'firstName' } };

    it('declares nothing at the root when the option is absent', () => {
      expect(compileSendDefinition({ connector }).localRecords).toBeUndefined();
    });

    it.each(['full', 'essentials'] as const)('declares %s at the root naming the step', (value) => {
      expect(compileSendDefinition({ connector, localRecord: value }).localRecords).toEqual([
        { step: 'send', localRecord: value },
      ]);
    });

    it.each([['keep'], [true], [null]])('refuses %p', (value) => {
      expect(() => compileSend({ connector, localRecord: value })).toThrow('WORKFLOW_INVALID');
    });
  });
});
