import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import { humanizeKey, listPersistedDataFields } from './collected-data-fields';

const definitionWith = (
  steps: Array<Record<string, { persist?: boolean }>>,
): NormalizedWorkflowDefinition =>
  ({
    steps: steps.map((data, index) => ({
      name: `step${index}`,
      data: Object.fromEntries(
        Object.entries(data).map(([key, field]) => [
          key,
          { type: 'text', required: true, ...field },
        ]),
      ),
    })),
  }) as unknown as NormalizedWorkflowDefinition;

describe('listPersistedDataFields', () => {
  it('lists persisted fields in step order', () => {
    const definition = definitionWith([{ email: {}, firstName: {} }, { phone: {} }]);

    expect(listPersistedDataFields(definition)).toEqual(['email', 'firstName', 'phone']);
  });

  it('skips fields declared with persist false and keeps the default as persisted', () => {
    const definition = definitionWith([{ password: { persist: false }, email: { persist: true } }]);

    expect(listPersistedDataFields(definition)).toEqual(['email']);
  });

  it('lists a field declared in two steps once, at its first position', () => {
    const definition = definitionWith([{ email: {} }, { phone: {}, email: {} }]);

    expect(listPersistedDataFields(definition)).toEqual(['email', 'phone']);
  });

  it('returns nothing for a definition without data', () => {
    expect(listPersistedDataFields(definitionWith([{}]))).toEqual([]);
  });
});

describe('humanizeKey', () => {
  it.each([
    ['firstName', 'First name'],
    ['document_number', 'Document number'],
    ['kyc-status', 'Kyc status'],
    ['userID', 'User ID'],
    ['HTTPServer', 'HTTP server'],
    ['___', '___'],
  ])('turns %s into %s', (key, label) => {
    expect(humanizeKey(key)).toBe(label);
  });
});
