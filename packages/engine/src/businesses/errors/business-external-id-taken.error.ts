/** A business of the organization already holds this external id (the unique index rejected it). */
export class BusinessExternalIdTakenError extends Error {
  constructor() {
    super('A business of this organization already has this external id.');
    this.name = 'BusinessExternalIdTakenError';
  }
}
