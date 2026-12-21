import { Injectable } from '@nestjs/common';
import { Webhook } from 'standardwebhooks';
import { SigningSecretsService } from './signing-secrets.service';

export type SignatureHeaders = {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
};

/** The headers `sign` writes; a request that signs must not declare any of them itself. */
export const SIGNATURE_HEADER_NAMES: readonly (keyof SignatureHeaders)[] = [
  'webhook-id',
  'webhook-timestamp',
  'webhook-signature',
];

const MILLISECONDS_PER_SECOND = 1000;

/**
 * Signs an outbound notification in the Standard Webhooks format (ADR 0078). While a rotation
 * window is open the signature header carries the current and the previous secret's signatures,
 * space-separated, so a receiver can switch secrets without dropping deliveries.
 */
@Injectable()
export class OutboundSigner {
  constructor(private readonly signingSecrets: SigningSecretsService) {}

  /** `body` must be the exact string sent. The signing time is taken on every call. */
  async sign(organizationId: string, messageId: string, body: string): Promise<SignatureHeaders> {
    const row = await this.signingSecrets.getOrCreateCurrent(organizationId);
    const signedAt = new Date();
    const signatures = [new Webhook(row.secret).sign(messageId, signedAt, body)];

    if (row.previousSecret !== null && row.previousExpiresAt > signedAt) {
      signatures.push(new Webhook(row.previousSecret).sign(messageId, signedAt, body));
    }

    return {
      'webhook-id': messageId,
      'webhook-timestamp': String(Math.floor(signedAt.getTime() / MILLISECONDS_PER_SECOND)),
      'webhook-signature': signatures.join(' '),
    };
  }
}
