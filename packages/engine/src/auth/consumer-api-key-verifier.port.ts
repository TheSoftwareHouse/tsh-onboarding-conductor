export const CONSUMER_API_KEY_VERIFIER = Symbol('CONSUMER_API_KEY_VERIFIER');

/** The header a consumer's backend sends its organization API key in; the plugin's own default. */
export const CONSUMER_API_KEY_HEADER = 'x-api-key';

/** `name` is the label the operator gave the key; audit rows copy it because revoking deletes the key. */
export type ConsumerApiKey = { keyId: string; organizationId: string; name: string | null };

export interface ConsumerApiKeyVerifierPort {
  /**
   * `null` for a key that does not verify: unknown, revoked, disabled or expired. Throws only on
   * an unexpected failure, which the caller must not report as a rejected credential.
   */
  verify(key: string): Promise<ConsumerApiKey | null>;
}
