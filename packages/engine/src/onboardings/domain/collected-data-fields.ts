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
