/**
 * Thrown at boot when a row of `encryption_keys` is wrapped under a master key this process holds
 * neither of: it matches neither `ENCRYPTION_KEY` nor `ENCRYPTION_KEY_PREVIOUS`, or it records no
 * fingerprint and `ENCRYPTION_KEY` does not open it. Names the fingerprint the row carries so the
 * operator knows which key to supply; fingerprints are not secret.
 */
export class EncryptionMasterKeyMismatchError extends Error {
  constructor(keyId: string, fingerprint: string | null) {
    super(
      fingerprint === null
        ? `Encryption key "${keyId}" records no master key fingerprint and ENCRYPTION_KEY does ` +
            'not unwrap it; start the engine with the master key this deployment was using'
        : `Encryption key "${keyId}" is wrapped under master key fingerprint "${fingerprint}", ` +
            'which matches neither ENCRYPTION_KEY nor ENCRYPTION_KEY_PREVIOUS; supply the key ' +
            'with that fingerprint as ENCRYPTION_KEY_PREVIOUS, or as ENCRYPTION_KEY if it is ' +
            'still the current one',
    );
    this.name = 'EncryptionMasterKeyMismatchError';
  }
}
