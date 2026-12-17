import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import {
  humanizeKey,
  listPersistedDataFields,
  projectCollectedData,
} from './collected-data-fields';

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

describe('projectCollectedData', () => {
  const definition = definitionWith([{ email: {}, firstName: {} }, { phone: {} }]);

  it('lists declared fields in step order with humanized labels', () => {
    const { fields } = projectCollectedData(
      { phone: '1', firstName: 'Ada', email: 'a@b.c' },
      definition,
    );

    expect(fields).toEqual([
      { key: 'email', label: 'Email', value: 'a@b.c' },
      { key: 'firstName', label: 'First name', value: 'Ada' },
      { key: 'phone', label: 'Phone', value: '1' },
    ]);
  });

  it('puts undeclared keys in otherData and skips declared fields that are absent', () => {
    const result = projectCollectedData({ email: 'a@b.c', extra: 1 }, definition);

    expect(result.fields).toEqual([{ key: 'email', label: 'Email', value: 'a@b.c' }]);
    expect(result.otherData).toEqual({ extra: 1 });
  });

  it('returns otherData null when every key is declared', () => {
    expect(projectCollectedData({ email: 'a@b.c' }, definition).otherData).toBeNull();
  });

  it('puts every key in otherData when the definition is null', () => {
    expect(projectCollectedData({ email: 'a@b.c', extra: 1 }, null)).toEqual({
      fields: [],
      otherData: { email: 'a@b.c', extra: 1 },
    });
  });
});
