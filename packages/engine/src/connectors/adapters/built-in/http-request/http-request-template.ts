import type { ConnectorExecutionContext } from '../../../ports/connector-adapter.port';
import type { HttpConnectorSecrets } from '../../../../config/http-connector-secrets.config';

export const TEMPLATE_ROOTS = ['payload', 'secrets', 'execution'] as const;

export type TemplateRoot = (typeof TEMPLATE_ROOTS)[number];

/**
 * `customerId` and `customerExternalId` are null until the onboarding has a customer; so is
 * `documentExpiresAt` while the expiry is unknown or the document is termless
 * (`documentTermless` is a boolean, false when unknown). A null is
 * treated like any other null value in the scope: a placeholder that is the whole value resolves
 * to null, and one embedded in text fails with "must resolve to a scalar" (as a payload field
 * holding null does). It is not rendered as an empty string.
 */
export const EXECUTION_TEMPLATE_KEYS = [
  'onboardingId',
  'stepName',
  'customerId',
  'customerExternalId',
  'documentExpiresAt',
  'documentTermless',
] as const;

export type ExecutionTemplateKey = (typeof EXECUTION_TEMPLATE_KEYS)[number];

export type TemplateReference = {
  readonly root: TemplateRoot;
  readonly path: readonly string[];
  readonly expression: string;
};

export type TemplateScope = {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly secrets: HttpConnectorSecrets;
  readonly execution: ConnectorExecutionContext;
};

type TemplateSegment =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'reference'; readonly reference: TemplateReference };

const PLACEHOLDER_PATTERN = /\{\{([^{}]*)\}\}/g;
const EXPRESSION_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_-]+)+$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isTemplateRoot = (value: string): value is TemplateRoot =>
  (TEMPLATE_ROOTS as readonly string[]).includes(value);

const parseReference = (rawExpression: string): TemplateReference => {
  const expression = rawExpression.trim();

  if (!EXPRESSION_PATTERN.test(expression)) {
    throw new Error(`Malformed placeholder expression "{{${rawExpression}}}"`);
  }

  const [root, ...path] = expression.split('.');

  if (!isTemplateRoot(root)) {
    throw new Error(
      `Unknown placeholder namespace "${root}" in "{{${expression}}}", expected one of ${TEMPLATE_ROOTS.join(', ')}`,
    );
  }

  if (root === 'payload' && path.length !== 1) {
    throw new Error(`Placeholder "{{${expression}}}" must reference exactly one payload key`);
  }

  if (root === 'secrets' && path.length !== 2) {
    throw new Error(`Placeholder "{{${expression}}}" must reference a secret as secrets.alias.key`);
  }

  if (root === 'execution') {
    const [key] = path;

    if (path.length !== 1 || !(EXECUTION_TEMPLATE_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `Placeholder "{{${expression}}}" must reference one of ${EXECUTION_TEMPLATE_KEYS.map((executionKey) => `execution.${executionKey}`).join(', ')}`,
      );
    }
  }

  return { root, path, expression };
};

export function parseTemplate(text: string): readonly TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const literal = text.slice(lastIndex, match.index);

    if (literal.length > 0) {
      segments.push({ kind: 'literal', text: literal });
    }

    segments.push({ kind: 'reference', reference: parseReference(match[1]) });
    lastIndex = match.index + match[0].length;
  }

  const trailingLiteral = text.slice(lastIndex);

  if (trailingLiteral.length > 0) {
    segments.push({ kind: 'literal', text: trailingLiteral });
  }

  for (const segment of segments) {
    if (
      segment.kind === 'literal' &&
      (segment.text.includes('{{') || segment.text.includes('}}'))
    ) {
      throw new Error(`Unbalanced placeholder braces in "${text}"`);
    }
  }

  return segments;
}

export function collectTemplateReferences(value: unknown): readonly TemplateReference[] {
  if (typeof value === 'string') {
    return parseTemplate(value).flatMap((segment) =>
      segment.kind === 'reference' ? [segment.reference] : [],
    );
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTemplateReferences(item));
  }

  if (isPlainObject(value)) {
    return Object.values(value).flatMap((item) => collectTemplateReferences(item));
  }

  return [];
}

const resolveExecutionValue = (
  execution: ConnectorExecutionContext,
  key: ExecutionTemplateKey,
): unknown => {
  const documentExpiry = execution.documentExpiry ?? null;

  if (key === 'documentExpiresAt') {
    return documentExpiry !== null && 'expiresAt' in documentExpiry
      ? documentExpiry.expiresAt
      : null;
  }

  if (key === 'documentTermless') {
    return documentExpiry !== null && 'termless' in documentExpiry;
  }

  return execution[key];
};

const resolveReference = (reference: TemplateReference, scope: TemplateScope): unknown => {
  if (reference.root === 'payload') {
    const [key] = reference.path;

    if (!Object.prototype.hasOwnProperty.call(scope.payload, key)) {
      throw new Error(`Payload field "${key}" is not available for "{{${reference.expression}}}"`);
    }

    return scope.payload[key];
  }

  if (reference.root === 'secrets') {
    const [alias, key] = reference.path;
    const aliasSecrets = scope.secrets[alias];

    if (!aliasSecrets || !Object.prototype.hasOwnProperty.call(aliasSecrets, key)) {
      throw new Error(`Secret "${alias}.${key}" is not configured`);
    }

    return aliasSecrets[key];
  }

  return resolveExecutionValue(scope.execution, reference.path[0] as ExecutionTemplateKey);
};

export type ResolveTemplateOptions = {
  /**
   * Percent-encodes every value of the `execution` namespace, for a template that is a URL: an
   * onboarding or customer id the consumer chose could otherwise carry a `/`, `?` or `#` into the
   * path or query. Payload and secret values are the author's own and are left as they are.
   */
  readonly encodeExecutionValues?: boolean;
};

const DOT_SEGMENTS = new Set(['.', '..']);

/** `encodeURIComponent` leaves a lone `.` or `..` as it is, and a URL parser reads either as navigation. */
const encodeExecutionValue = (reference: TemplateReference, resolved: unknown): unknown => {
  if (reference.root !== 'execution' || typeof resolved !== 'string') {
    return resolved;
  }

  if (DOT_SEGMENTS.has(resolved)) {
    throw new Error(
      `Placeholder "{{${reference.expression}}}" resolves to "${resolved}", which a URL reads as a path segment`,
    );
  }

  return encodeURIComponent(resolved);
};

export function resolveTemplateValue(
  value: unknown,
  scope: TemplateScope,
  options: ResolveTemplateOptions = {},
): unknown {
  const resolveOne = (reference: TemplateReference): unknown => {
    const resolved = resolveReference(reference, scope);

    return options.encodeExecutionValues ? encodeExecutionValue(reference, resolved) : resolved;
  };

  if (typeof value === 'string') {
    const segments = parseTemplate(value);

    if (segments.length === 1 && segments[0].kind === 'reference') {
      return resolveOne(segments[0].reference);
    }

    return segments
      .map((segment) => {
        if (segment.kind === 'literal') {
          return segment.text;
        }

        const resolved = resolveOne(segment.reference);

        if (typeof resolved === 'object' || resolved === undefined) {
          throw new Error(
            `Placeholder "{{${segment.reference.expression}}}" must resolve to a scalar when embedded in text`,
          );
        }

        return String(resolved);
      })
      .join('');
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, scope, options));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveTemplateValue(item, scope, options)]),
    );
  }

  return value;
}
