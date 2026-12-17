import { NotFoundException } from '@nestjs/common';

export class DocumentNotFoundException extends NotFoundException {
  static readonly apiDescription =
    'The onboarding has no readable document with this id: it is unknown, belongs to another ' +
    'onboarding or organization, was never completed, or its onboarding no longer keeps its documents.';

  constructor() {
    super({
      code: 'DOCUMENT_NOT_FOUND',
      message: 'DOCUMENT_NOT_FOUND',
    });
  }
}
