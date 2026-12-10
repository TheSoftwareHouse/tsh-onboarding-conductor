import { createCipheriv, randomBytes } from 'node:crypto';
import { EncryptionFailedError } from './errors/encryption-failed.error';
import { LocalMasterKeyProvider } from './local-master-key.provider';

const KEY_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';

describe('LocalMasterKeyProvider', () => {
  const key = randomBytes(32);
  const provider = new LocalMasterKeyProvider(key);

  it('round-trips a data key', async () => {
    const dataKey = randomBytes(32);
    const wrapped = await provider.wrap(dataKey, KEY_ID);

    expect(await provider.unwrap(wrapped, KEY_ID)).toEqual(dataKey);
  });

  it('fails to unwrap under a different AAD', async () => {
    const wrapped = await provider.wrap(randomBytes(32), KEY_ID);

    await expect(provider.unwrap(wrapped, 'another-id')).rejects.toBeInstanceOf(
      EncryptionFailedError,
    );
  });

  it('fails to unwrap under a different master key', async () => {
    const wrapped = await provider.wrap(randomBytes(32), KEY_ID);

    await expect(
      new LocalMasterKeyProvider(randomBytes(32)).unwrap(wrapped, KEY_ID),
    ).rejects.toBeInstanceOf(EncryptionFailedError);
  });

  it('rejects a value too short to hold an IV and tag', async () => {
    await expect(provider.unwrap('AAAA', KEY_ID)).rejects.toBeInstanceOf(EncryptionFailedError);
  });

  it('derives a stable fingerprint that differs between keys and hides the key', () => {
    const other = new LocalMasterKeyProvider(randomBytes(32));

    expect(new LocalMasterKeyProvider(key).fingerprint).toBe(provider.fingerprint);
    expect(other.fingerprint).not.toBe(provider.fingerprint);
    expect(provider.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(provider.fingerprint).not.toContain(key.toString('hex').slice(0, 8));
  });

  it('unwraps a value wrapped in the key ring format, base64(iv||tag||ct) with the key id as AAD', async () => {
    const dataKey = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(KEY_ID, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(dataKey), cipher.final()]);
    const fixture = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');

    expect(await provider.unwrap(fixture, KEY_ID)).toEqual(dataKey);
  });
});
