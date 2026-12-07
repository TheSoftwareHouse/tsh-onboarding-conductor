import { isWorkflowDefinitionUnavailable } from './is-workflow-definition-unavailable';
import { WorkflowNotFoundException } from './workflow-not-found.exception';
import { WorkflowRevisionNotFoundError } from './workflow-revision-not-found.error';

describe('isWorkflowDefinitionUnavailable', () => {
  it('is true for a workflow or revision outside the active scopes', () => {
    expect(isWorkflowDefinitionUnavailable(new WorkflowNotFoundException())).toBe(true);
    expect(isWorkflowDefinitionUnavailable(new WorkflowRevisionNotFoundError('flow', 1))).toBe(
      true,
    );
  });

  it('is false for any other error or value', () => {
    expect(isWorkflowDefinitionUnavailable(new Error('boom'))).toBe(false);
    expect(isWorkflowDefinitionUnavailable(null)).toBe(false);
  });
});
