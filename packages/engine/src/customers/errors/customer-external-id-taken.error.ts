/** A customer of the organization already holds this external id (the unique index rejected it). */
export class CustomerExternalIdTakenError extends Error {
  constructor() {
    super('A customer of this organization already has this external id.');
    this.name = 'CustomerExternalIdTakenError';
  }
}
