/** The better-auth instance; `null` when `ADMIN_AUTH_ENABLED` is not `true`. */
export const BETTER_AUTH = Symbol('BETTER_AUTH');

/** The `pg` pool better-auth reads and writes through; `null` when admin auth is off. */
export const BETTER_AUTH_POOL = Symbol('BETTER_AUTH_POOL');

/**
 * The api-key plugin configuration organization keys are registered and verified under. The
 * factory registers it and the verifier selects it, so a second key kind cannot verify as one.
 */
export const ORGANIZATION_KEY_CONFIG_ID = 'organization';
