import type { WorkflowDraftErrorCode } from '@/api/workflows/workflow-drafts';

/** What the operator reads for each refusal the engine names on a draft route. */
export const DRAFT_ERROR_MESSAGES: Record<WorkflowDraftErrorCode, string> = {
  WORKFLOW_VERSION_EXISTS: 'This workflow already has that version. Choose another version number.',
  WORKFLOW_DRAFT_EXISTS:
    'This workflow already has a draft. Open or delete it before starting another.',
  WORKFLOW_SCOPE_CONFLICT:
    'That id belongs to a built-in or fixture workflow. Choose a different workflow id.',
  WORKFLOW_DRAFT_IN_USE: 'Onboardings already use this draft, so it cannot be changed.',
  WORKFLOW_VERSION_NOT_DRAFT: 'This version is no longer a draft.',
  WORKFLOW_VERSION_NOT_LATEST:
    'A newer version of this workflow is already published. Renumber the draft above it.',
  WORKFLOW_INVALID: 'The document is not a valid workflow document.',
  WORKFLOW_CONNECTOR_DECLARATION_INVALID: 'A connector declaration in the document is invalid.',
  WORKFLOW_SOURCE_KEY_CONFLICT: 'Another workflow already uses one of this document’s source keys.',
  WORKFLOW_NOT_FOUND: 'This workflow no longer exists.',
  AGREEMENT_NOT_PUBLISHED:
    'An agreement this workflow uses has no published version. Publish it, then publish this workflow.',
};

/**
 * What is wrong, per `reason` of a `WORKFLOW_INVALID` refusal. Declared again here rather than
 * imported: the engine's list lives in a `@tsh/ddl-schema` path the panel may not reach.
 */
const WORKFLOW_INVALID_REASONS: Record<string, string> = {
  INVALID_SHAPE: 'Not the shape a workflow document takes',
  UNKNOWN_PROPERTY: 'A property the workflow format does not know',
  INVALID_VALUE: 'A value that is not allowed here',
  DUPLICATE_STEP_NAME: 'A step name another step already has',
  DUPLICATE_FIELD_NAME: 'A field another step already stores',
  DUPLICATE_TRANSITION: 'The same transition twice',
  INVALID_TRANSITIONS: 'Transitions that cannot run as written',
  UNKNOWN_TARGET: 'A target step that does not exist',
  INVALID_TERMINAL_STEP: 'A terminal step that breaks the terminal-step rules',
};

/** The reason as a phrase the operator can act on, or `undefined` for a reason the panel does not know. */
export function findInvalidReasonText(reason: string): string | undefined {
  return Object.hasOwn(WORKFLOW_INVALID_REASONS, reason)
    ? WORKFLOW_INVALID_REASONS[reason]
    : undefined;
}

/** `findInvalidReasonText`, keeping a reason the panel does not know as the engine sent it. */
export function describeInvalidReason(reason: string): string {
  return findInvalidReasonText(reason) ?? reason;
}

/** The publish refusal's copy once the engine has named the agreement. */
export function agreementNotPublishedMessage(key: string): string {
  return `Agreement “${key}” has no published version. Publish it, then publish this workflow.`;
}
