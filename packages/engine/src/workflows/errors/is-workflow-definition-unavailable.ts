import { WorkflowNotFoundException } from './workflow-not-found.exception';
import { WorkflowRevisionNotFoundError } from './workflow-revision-not-found.error';

/** True when a definition lookup failed because the version is outside the active scopes. */
export const isWorkflowDefinitionUnavailable = (error: unknown): boolean =>
  error instanceof WorkflowNotFoundException || error instanceof WorkflowRevisionNotFoundError;
