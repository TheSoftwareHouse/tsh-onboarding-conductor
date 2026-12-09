import { parseWorkflowDocument } from './parse-workflow-document';

/** A failure path's authored step, e.g. `steps[3].edges.success`. */
const STEP_PATH = /^steps\[(\d+)\]/;
/** A failure path's agreement, e.g. `agreements[1].acceptedWhen`, which binds to a step by name. */
const AGREEMENT_PATH = /^agreements\[(\d+)\]/;

function readName(entry: unknown, member: 'name' | 'step'): string | null {
  const value = (entry as Record<string, unknown> | undefined)?.[member];
  return typeof value === 'string' ? value : null;
}

/** The name of the step a compile failure points at, read from the text that was compiled. */
export function findFailedStep(text: string, path: string | undefined): string | null {
  if (path === undefined) return null;
  const stepIndex = STEP_PATH.exec(path)?.[1];
  const agreementIndex = AGREEMENT_PATH.exec(path)?.[1];
  if (stepIndex === undefined && agreementIndex === undefined) return null;
  const parsed = parseWorkflowDocument(text);
  if (!parsed.ok) return null;
  const document = parsed.document as { steps?: unknown; agreements?: unknown };
  if (stepIndex !== undefined) {
    const steps = Array.isArray(document.steps) ? (document.steps as unknown[]) : [];
    return readName(steps[Number(stepIndex)], 'name');
  }
  const agreements = Array.isArray(document.agreements) ? (document.agreements as unknown[]) : [];
  return readName(agreements[Number(agreementIndex)], 'step');
}
