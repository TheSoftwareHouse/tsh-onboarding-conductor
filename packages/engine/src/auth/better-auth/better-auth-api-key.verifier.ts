import type { ConsumerApiKey, ConsumerApiKeyVerifierPort } from '../consumer-api-key-verifier.port';
import { ORGANIZATION_KEY_CONFIG_ID } from './better-auth.tokens';
import type { BetterAuthInstance } from './load-better-auth';

/** The slice of the instance's `api` this adapter calls; the plugin endpoints are not in the base type. */
type ApiKeyApi = {
  verifyApiKey(input: { body: { key: string; configId: string } }): Promise<{
    valid: boolean;
    key: { id: string; referenceId: string; name: string | null } | null;
  }>;
};

/**
 * Verifies organization API keys through the better-auth api-key plugin, so hashing, expiry and
 * the revoked or disabled states stay the plugin's. The plugin folds every failure into an invalid
 * result, which is why this adapter has no outage case: a store failure answers as a bad key.
 * The key value is passed through and never logged.
 */
export class BetterAuthApiKeyVerifier implements ConsumerApiKeyVerifierPort {
  constructor(private readonly auth: BetterAuthInstance) {}

  async verify(key: string): Promise<ConsumerApiKey | null> {
    const result = await this.api.verifyApiKey({
      body: { key, configId: ORGANIZATION_KEY_CONFIG_ID },
    });

    if (!result.valid || !result.key) {
      return null;
    }

    return {
      keyId: result.key.id,
      organizationId: result.key.referenceId,
      name: result.key.name,
    };
  }

  private get api(): ApiKeyApi {
    return this.auth.api as unknown as ApiKeyApi;
  }
}
