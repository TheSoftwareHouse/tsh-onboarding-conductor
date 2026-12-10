import { ConflictException } from '@nestjs/common';

export class BusinessExternalIdTakenException extends ConflictException {
  static readonly apiDescription =
    'A business of the organization, or an open onboarding that has not created its business yet, already holds this external ID. Raised for a `businessExternalId` at start and when the step creates the business.';

  constructor() {
    super({
      code: 'BUSINESS_EXTERNAL_ID_TAKEN',
      message: 'BUSINESS_EXTERNAL_ID_TAKEN',
    });
  }
}
