import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';

export const listPersistedDataFields = (definition: NormalizedWorkflowDefinition): string[] => {
  const fields = new Set<string>();
  for (const step of definition.steps) {
    for (const [field, declaration] of Object.entries(step.data)) {
      if (declaration.persist !== false) {
        fields.add(field);
      }
    }
  }
  return [...fields];
};

export const humanizeKey = (key: string): string => {
  const words = key
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => (/^[A-Z]{2,}$/.test(word) ? word : word.toLowerCase()));

  if (words.length === 0) {
    return key;
  }

  const label = words.join(' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export type ProjectedCollectedData = {
  fields: { key: string; label: string; value: unknown }[];
  otherData: Record<string, unknown> | null;
};

/**
 * Splits an onboarding's context into the fields the definition declares as persisted, in step
 * order, and everything else. Without a definition every key is "other".
 */
export const projectCollectedData = (
  context: Record<string, unknown>,
  definition: NormalizedWorkflowDefinition | null,
): ProjectedCollectedData => {
  const declared = definition === null ? [] : listPersistedDataFields(definition);
  const declaredKeys = new Set(declared);
  const other = Object.entries(context).filter(([key]) => !declaredKeys.has(key));

  return {
    fields: declared
      .filter((key) => key in context)
      .map((key) => ({ key, label: humanizeKey(key), value: context[key] })),
    otherData: other.length === 0 ? null : Object.fromEntries(other),
  };
};
