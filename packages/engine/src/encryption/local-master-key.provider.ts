import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { EncryptionFailedError } from './errors/encryption-failed.error';
import type { MasterKeyProvider } from './master-key-provider.port';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const FINGERPRINT_BYTES = 16;
const FINGERPRINT_LABEL = 'tsh-onboarding-conductor/master-key-fingerprint/v1';

/**
 * A master key held in process memory, taken already decoded from configuration. Wire format is
 * `base64(iv || authTag || ciphertext)` with the data key's id as AAD, so a wrapped value copied
 * onto another row's id fails to unwrap. The fingerprint is a keyed hash of a fixed label, so it
 * identifies the key without revealing anything about it.
 */
export class LocalMasterKeyProvider implements MasterKeyProvider {
  readonly fingerprint: string;

  constructor(private readonly key: Buffer) {
    this.fingerprint = createHmac('sha256', key)
      .update(FINGERPRINT_LABEL)
      .digest()
      .subarray(0, FINGERPRINT_BYTES)
      .toString('hex');
  }

  wrap(dataKey: Buffer, aad: string): Promise<string> {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));

    const ciphertext = Buffer.concat([cipher.update(dataKey), cipher.final()]);

    return Promise.resolve(Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64'));
  }

  unwrap(wrappedKey: string, aad: string): Promise<Buffer> {
    const raw = Buffer.from(wrappedKey, 'base64');

    if (raw.length < IV_BYTES + AUTH_TAG_BYTES) {
      return Promise.reject(
        new EncryptionFailedError(
          `wrapped key "${aad}" is too short to contain an IV and auth tag`,
        ),
      );
    }

    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, raw.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES));

      return Promise.resolve(
        Buffer.concat([decipher.update(raw.subarray(IV_BYTES + AUTH_TAG_BYTES)), decipher.final()]),
      );
    } catch {
      // Never surface the node:crypto error: it can include buffer contents.
      return Promise.reject(new EncryptionFailedError(`wrapped key "${aad}" failed to unwrap`));
    }
  }
}
