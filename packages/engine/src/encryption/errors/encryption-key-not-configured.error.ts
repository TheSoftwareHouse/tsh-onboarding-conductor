/**
 * Thrown at boot when `ENCRYPTION_KEY` is empty: the engine encrypts everything it stores and
 * cannot start without the master key that protects its data keys. Never carries material — there
 * is none to carry.
 */
export class EncryptionKeyNotConfiguredError extends Error {
  constructor() {
    super(
      'ENCRYPTION_KEY is required: the engine cannot start without the master key that wraps ' +
        'its data keys — set it, or copy .env.dist for a development key',
    );
    this.name = 'EncryptionKeyNotConfiguredError';
  }
}
