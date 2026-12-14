const ENCRYPTION_KEY_BYTES = 32;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The master key `.env.dist` ships, so a fresh clone boots. It is public: `validateConfig` refuses
 * it when `NODE_ENV=production`. Never use it to protect real data.
 */
export const DEVELOPMENT_ENCRYPTION_KEY = 'BJe1t6B5Gy6lz6du9BnFv/NN7XINO5oUStAC5kAbaKM=';

/**
 * Whether an optional key variable is present at all. `docker-compose.yml` forwards an unset
 * `ENCRYPTION_KEY_PREVIOUS` as an empty string, which counts as absent here.
 */
export function isEncryptionKeyConfigured(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

/**
 * Decodes a master key variable (`ENCRYPTION_KEY` unless `name` says otherwise) from base64 and
 * enforces it is exactly 32 bytes, the key length AES-256-GCM requires. `validateConfig` calls this
 * so a malformed key fails startup rather than the first wrap; the key ring calls it to wrap and
 * unwrap data keys. Never logs, echoes or otherwise exposes the value it is given.
 */
export function parseEncryptionKey(value: string | undefined, name = 'ENCRYPTION_KEY'): Buffer {
  const trimmed = value?.trim() ?? '';

  if (trimmed.length === 0) {
    throw new Error(`${name} is not configured`);
  }

  if (trimmed.length % 4 !== 0 || !BASE64_PATTERN.test(trimmed)) {
    throw new Error(`${name} must be valid base64`);
  }

  const decoded = Buffer.from(trimmed, 'base64');

  // Buffer.from('base64') never throws on malformed input, so the round trip above is what
  // actually rejects a string that merely looks like base64 but is not.
  if (decoded.toString('base64') !== trimmed) {
    throw new Error(`${name} must be valid base64`);
  }

  if (decoded.length !== ENCRYPTION_KEY_BYTES) {
    throw new Error(
      `${name} must decode to exactly ${ENCRYPTION_KEY_BYTES} bytes (got ${decoded.length})`,
    );
  }

  return decoded;
}
