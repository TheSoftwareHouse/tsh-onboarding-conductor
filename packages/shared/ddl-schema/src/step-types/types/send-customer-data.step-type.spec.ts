import type { RawWorkflowStep } from '../../workflow-contract';
import { compileWorkflow } from '../workflow.compiler';

const compileSend = (config: Record<string, unknown>) =>
  compileWorkflow({
    id: 'single',
    version: 1,
    steps: [
      { name: 'send', type: 'send-customer-data', config, edges: { success: 'done' } },
      { name: 'done', type: 'terminal', config: { outcome: 'approved' } },
    ] satisfies RawWorkflowStep[],
  }).steps.find((step) => step.name === 'send');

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
});
