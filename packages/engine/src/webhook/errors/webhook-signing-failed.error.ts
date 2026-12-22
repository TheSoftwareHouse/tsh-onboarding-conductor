/**
 * An outbox attempt could not be signed, so nothing was sent. It carries no cause on purpose: the
 * decrypt layer's error must not reach the audit trail.
 */
export class WebhookSigningFailedError extends Error {
  constructor() {
    super('CLIENT_WEBHOOK_SIGNING_FAILED');
    this.name = 'WebhookSigningFailedError';
  }
}
