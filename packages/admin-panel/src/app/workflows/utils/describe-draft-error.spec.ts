import { describe, expect, it } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { describeDraftError } from './describe-draft-error';

describe('describeDraftError', () => {
  it('names the agreement a publish refusal carries', () => {
    const error = new ApiError('AGREEMENT_NOT_PUBLISHED', {
      status: 409,
      code: 'AGREEMENT_NOT_PUBLISHED',
      body: { code: 'AGREEMENT_NOT_PUBLISHED', key: 'terms' },
    });

    expect(describeDraftError(error)).toBe(
      'Agreement “terms” has no published version. Publish it, then publish this workflow.',
    );
  });

  it('appends the reason and path for other refusals', () => {
    const error = new ApiError('WORKFLOW_INVALID', {
      status: 400,
      code: 'WORKFLOW_INVALID',
      body: { code: 'WORKFLOW_INVALID', reason: 'INVALID_SHAPE', path: 'id' },
    });

    expect(describeDraftError(error)).toBe(
      'The document is not a valid workflow document. (Not the shape a workflow document takes at id)',
    );
  });

  it('says what is wrong in words for a field two steps store', () => {
    const error = new ApiError('WORKFLOW_INVALID', {
      status: 400,
      code: 'WORKFLOW_INVALID',
      body: { code: 'WORKFLOW_INVALID', reason: 'DUPLICATE_FIELD_NAME', path: 'steps[3]' },
    });

    expect(describeDraftError(error)).toBe(
      'The document is not a valid workflow document. (A field another step already stores at steps[3])',
    );
  });

  it('falls back to the error message for an unnamed failure', () => {
    expect(describeDraftError(new ApiError('Request failed', { status: 500 }))).toBe(
      'Request failed',
    );
  });
});
