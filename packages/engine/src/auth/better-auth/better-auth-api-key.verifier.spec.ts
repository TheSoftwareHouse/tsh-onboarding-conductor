import { BetterAuthApiKeyVerifier } from './better-auth-api-key.verifier';
import { ORGANIZATION_KEY_CONFIG_ID } from './better-auth.tokens';
import type { BetterAuthInstance } from './load-better-auth';

function createSut(verifyApiKey: jest.Mock) {
  return new BetterAuthApiKeyVerifier({ api: { verifyApiKey } } as unknown as BetterAuthInstance);
}

describe('BetterAuthApiKeyVerifier', () => {
  it('maps a valid key to its id, label and the organization it belongs to', async () => {
    const verifyApiKey = jest.fn().mockResolvedValue({
      valid: true,
      key: { id: 'key-1', referenceId: 'org-1', name: 'Back end' },
    });

    await expect(createSut(verifyApiKey).verify('osk_secret')).resolves.toEqual({
      keyId: 'key-1',
      organizationId: 'org-1',
      name: 'Back end',
    });
  });

  it('maps a key without a label to a null name', async () => {
    const verifyApiKey = jest
      .fn()
      .mockResolvedValue({ valid: true, key: { id: 'key-1', referenceId: 'org-1', name: null } });

    await expect(createSut(verifyApiKey).verify('osk_secret')).resolves.toEqual({
      keyId: 'key-1',
      organizationId: 'org-1',
      name: null,
    });
  });

  it('always verifies against the organization key configuration', async () => {
    const verifyApiKey = jest.fn().mockResolvedValue({
      valid: true,
      key: { id: 'key-1', referenceId: 'org-1', name: 'Back end' },
    });

    await createSut(verifyApiKey).verify('osk_secret');

    expect(verifyApiKey).toHaveBeenCalledWith({
      body: { key: 'osk_secret', configId: ORGANIZATION_KEY_CONFIG_ID },
    });
  });

  it('maps a key that does not verify to null', async () => {
    const verifyApiKey = jest.fn().mockResolvedValue({
      valid: false,
      error: { code: 'KEY_NOT_FOUND', message: 'Invalid API key.' },
      key: null,
    });

    await expect(createSut(verifyApiKey).verify('osk_unknown')).resolves.toBeNull();
  });

  it('maps a valid result without a key to null rather than inventing an organization', async () => {
    const verifyApiKey = jest.fn().mockResolvedValue({ valid: true, error: null, key: null });

    await expect(createSut(verifyApiKey).verify('osk_secret')).resolves.toBeNull();
  });
});
