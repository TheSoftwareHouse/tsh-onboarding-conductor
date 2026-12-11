/**
 * Wraps and unwraps data keys under a master key without ever exposing the master key's bytes,
 * so a local key and a managed key service can sit behind the same seam. Async because a managed
 * service is a network call.
 */
export interface MasterKeyProvider {
  /** Stable, non-secret id of this master key, stored beside every data key wrapped under it. */
  readonly fingerprint: string;
  /** Wraps a data key; `aad` is bound to the result and must be supplied again to unwrap. */
  wrap(dataKey: Buffer, aad: string): Promise<string>;
  /** Recovers a data key, throwing `EncryptionFailedError` on a wrong key, AAD or tampering. */
  unwrap(wrappedKey: string, aad: string): Promise<Buffer>;
}
