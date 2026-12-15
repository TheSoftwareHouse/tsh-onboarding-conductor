/**
 * Pure helpers for the customer-data file adapter (ADR 0071): the object key, the JSON and CSV
 * bodies, and the bucket and prefix settings checks. No framework, no I/O.
 */

export type CustomerDataFormat = 'json' | 'csv';

/** The same envelope the HTTP adapter posts. */
export interface CustomerDataEnvelope {
  onboardingId: string;
  customerId: string;
  externalId: string | null;
  data: Record<string, unknown>;
}

export interface CustomerDataObjectKeyInput {
  /** A prefix already accepted by `parsePrefix`; `''` when there is none. */
  prefix: string;
  customerId: string;
  onboardingId: string;
  stepName: string;
  format: CustomerDataFormat;
}

const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]+[a-z0-9]$/;
const BUCKET_MIN_LENGTH = 3;
const BUCKET_MAX_LENGTH = 63;
/** Shapes S3 refuses that the pattern alone lets through: `..`, `.-`, `-.` and an IPv4 address. */
const BUCKET_FORBIDDEN_SEQUENCE = /\.\.|\.-|-\./;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;
const PREFIX_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const ENGINE_RESERVED_ROOT = 'onboardings';
const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];
/** The CSV's leading columns; a payload key may not reuse one of these names. */
export const CSV_ENVELOPE_COLUMNS: readonly string[] = ['onboardingId', 'customerId', 'externalId'];

export function buildCustomerDataObjectKey(input: CustomerDataObjectKeyInput): string {
  const prefix = input.prefix.replace(/\/$/, '');
  const name = `${input.customerId}/${input.onboardingId}-${input.stepName}.${input.format}`;

  return prefix === '' ? name : `${prefix}/${name}`;
}

export function serializeCustomerDataJson(envelope: CustomerDataEnvelope): Buffer {
  return Buffer.from(
    JSON.stringify({
      onboardingId: envelope.onboardingId,
      customerId: envelope.customerId,
      externalId: envelope.externalId,
      data: envelope.data,
    }),
    'utf8',
  );
}

/** RFC 4180: one header row and one data row, CRLF line ends, UTF-8 without a BOM. */
export function serializeCustomerDataCsv(envelope: CustomerDataEnvelope): Buffer {
  const header = [...CSV_ENVELOPE_COLUMNS, ...Object.keys(envelope.data)];
  const row = [
    envelope.onboardingId,
    envelope.customerId,
    envelope.externalId,
    ...Object.values(envelope.data),
  ];

  return Buffer.from(`${toCsvLine(header)}\r\n${toCsvLine(row)}\r\n`, 'utf8');
}

/**
 * The bucket name, or `undefined` when S3 would refuse it: outside 3-63 characters, off the
 * pattern, holding `..`, `.-` or `-.`, or shaped like an IPv4 address.
 */
export function parseBucket(value: string): string | undefined {
  if (
    value.length < BUCKET_MIN_LENGTH ||
    value.length > BUCKET_MAX_LENGTH ||
    !BUCKET_PATTERN.test(value) ||
    BUCKET_FORBIDDEN_SEQUENCE.test(value) ||
    IPV4_PATTERN.test(value)
  ) {
    return undefined;
  }

  return value;
}

/**
 * The prefix without its one trailing `/` (`''` when none), or `undefined` when it is invalid.
 * In the engine's own bucket a prefix is mandatory and may not start under `onboardings`.
 */
export function parsePrefix(
  prefix: string | undefined,
  engineBucket: string,
  bucket: string,
): string | undefined {
  const isEngineBucket = bucket === engineBucket;
  const normalized = (prefix ?? '').replace(/\/$/, '');

  if (normalized === '') {
    // Only an absent prefix may be empty; a lone `/` is not one.
    const absent = prefix === undefined || prefix === '';

    return absent && !isEngineBucket ? '' : undefined;
  }

  const segments = normalized.split('/');

  if (
    segments.some((segment) => segment === '.' || segment === '..') ||
    !segments.every((segment) => PREFIX_SEGMENT_PATTERN.test(segment))
  ) {
    return undefined;
  }

  if (isEngineBucket && segments[0] === ENGINE_RESERVED_ROOT) {
    return undefined;
  }

  return normalized;
}

function toCsvLine(cells: unknown[]): string {
  return cells.map((cell) => quoteCsvCell(neutralizeFormula(stringifyCell(cell)))).join(',');
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return String(value);
}

function neutralizeFormula(text: string): string {
  return FORMULA_TRIGGERS.some((trigger) => text.startsWith(trigger)) ? `'${text}` : text;
}

function quoteCsvCell(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
