import { describe, expect, it } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { describeDraftError } from './describe-draft-error';

describe('describeDraftError', () => {
  it('names the agreement a publish refusal carries', () => {
    const error = new ApiError('AGREEMENT_NOT_PUBLISHED', {
      status: 503,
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
      'The document is not a valid workflow document. (INVALID_SHAPE at id)',
    );
  });

  it('falls back to the error message for an unnamed failure', () => {
    expect(describeDraftError(new ApiError('Request failed', { status: 500 }))).toBe(
      'Request failed',
    );
  });
});
