import { readDraftError } from '@/api/workflows/workflow-drafts';
import type { ApiError } from '@/services/api/api-error';
import {
  agreementNotPublishedMessage,
  describeInvalidReason,
  DRAFT_ERROR_MESSAGES,
} from '../constants/draft-messages';

/** The operator-facing text for a failed draft write: the code's own copy, plus where the engine located it. */
export function describeDraftError(error: ApiError): string {
  const draftError = readDraftError(error);
  if (draftError === null) {
    return error.message;
  }

  if (draftError.code === 'AGREEMENT_NOT_PUBLISHED' && draftError.key !== undefined) {
    return agreementNotPublishedMessage(draftError.key);
  }

  const reason =
    draftError.reason === undefined ? undefined : describeInvalidReason(draftError.reason);
  const location = [reason, draftError.path].filter((part) => part !== undefined).join(' at ');
  const base = DRAFT_ERROR_MESSAGES[draftError.code];

  return location === '' ? base : `${base} (${location})`;
}
