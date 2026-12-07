import { ConflictException } from '@nestjs/common';

/** A draft declares an agreement family with no published version; 409 because the operator publishing it can fix that (ADR 0059). */
export class DraftAgreementNotPublishedException extends ConflictException {
  static readonly apiDescription =
    'The draft declares an agreement family nobody has published a version of; `key` names it. ' +
    'Publish the agreement, then send the same request again. Not worth retrying automatically.';

  constructor(key = '') {
    super({
      code: 'AGREEMENT_NOT_PUBLISHED',
      message: 'AGREEMENT_NOT_PUBLISHED',
      key,
    });
  }
}
