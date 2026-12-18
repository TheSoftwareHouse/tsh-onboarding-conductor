/**
 * The connector's provider has no read-back of its verification detail. The onboardings service
 * answers it as the route's 404; it never crosses HTTP unmapped.
 */
export class VerificationDetailUnsupportedError extends Error {
  constructor(readonly connectorId: string) {
    super(`Connector ${connectorId} cannot read the provider's verification detail`);
    this.name = 'VerificationDetailUnsupportedError';
  }
}
