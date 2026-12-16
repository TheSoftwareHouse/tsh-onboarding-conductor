import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import { encodeCsvLine } from '../../utils/csv.util';
import { humanizeKey, listPersistedDataFields } from './collected-data-fields';

export const CSV_BOM = '﻿';

const CSV_LINE_END = '\r\n';
const OTHER_DATA_KEY = 'otherData';
const FIXED_COLUMNS = [
  'onboardingId',
  'workflowId',
  'workflowVersion',
  'status',
  'currentStep',
  'agreementStatus',
  'rejectionReason',
  'createdAt',
  'updatedAt',
  'completedAt',
] as const;

export interface OnboardingsCsvColumns {
  scoreNames: readonly string[];
  dataFields: readonly string[];
}

export interface OnboardingsCsvRecord {
  onboardingId: string;
  workflowId: string;
  workflowVersion: number;
  status: string;
  currentStep: string;
  agreementStatus: string | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  scores: Readonly<Record<string, unknown>>;
  context: Readonly<Record<string, unknown>>;
}

const compareDefinitions = (
  left: NormalizedWorkflowDefinition,
  right: NormalizedWorkflowDefinition,
): number => {
  if (left.id !== right.id) {
    return left.id < right.id ? -1 : 1;
  }
  return left.version - right.version;
};

export const buildOnboardingsCsvColumns = (
  definitions: readonly NormalizedWorkflowDefinition[],
): OnboardingsCsvColumns => {
  const scoreNames = new Set<string>();
  const dataFields = new Set<string>();

  for (const definition of [...definitions].sort(compareDefinitions)) {
    for (const name of Object.keys(definition.scores)) {
      scoreNames.add(name);
    }
    for (const field of listPersistedDataFields(definition)) {
      dataFields.add(field);
    }
  }

  return { scoreNames: [...scoreNames].sort(), dataFields: [...dataFields] };
};

const toCsvLine = (cells: readonly unknown[]): string => encodeCsvLine(cells) + CSV_LINE_END;

export const toOnboardingsCsvHeader = (columns: OnboardingsCsvColumns): string =>
  toCsvLine([
    ...FIXED_COLUMNS.map(humanizeKey),
    ...columns.scoreNames.map((name) => `${humanizeKey(name)} score`),
    ...columns.dataFields.map(humanizeKey),
    humanizeKey(OTHER_DATA_KEY),
  ]);

export const toOnboardingsCsvRow = (
  row: OnboardingsCsvRecord,
  columns: OnboardingsCsvColumns,
): string => {
  const declared = new Set(columns.dataFields);
  const uncovered = Object.fromEntries(
    Object.entries(row.context).filter(([key]) => !declared.has(key)),
  );

  return toCsvLine([
    ...FIXED_COLUMNS.map((column) => row[column]),
    ...columns.scoreNames.map((name) => row.scores[name]),
    ...columns.dataFields.map((field) => row.context[field]),
    Object.keys(uncovered).length > 0 ? uncovered : null,
  ]);
};
