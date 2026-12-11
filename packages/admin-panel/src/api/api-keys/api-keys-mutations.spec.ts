import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiKey, revokeApiKey } from './api-keys';
import { apiKeysMutations } from './api-keys-mutations';
import { apiKeysQueries } from './api-keys-queries';

vi.mock('./api-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api-keys')>()),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));

const CONTEXT = { client: undefined as never, meta: undefined };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('apiKeysMutations', () => {
  it('refreshes the key list after a create or a revoke', () => {
    for (const write of [apiKeysMutations.create(), apiKeysMutations.revoke()]) {
      const awaits = write.meta?.awaits;
      const keys = typeof awaits === 'function' ? awaits(undefined, undefined) : awaits;
      expect(keys).toEqual([apiKeysQueries.all()]);
    }
  });

  it('creates across the module boundary', async () => {
    await apiKeysMutations.create().mutationFn?.({ organizationId: 'org-1', name: 'CI' }, CONTEXT);

    expect(createApiKey).toHaveBeenCalledWith('org-1', 'CI');
  });

  it('revokes across the module boundary', async () => {
    await apiKeysMutations.revoke().mutationFn?.('k-1', CONTEXT);

    expect(revokeApiKey).toHaveBeenCalledWith('k-1');
  });
});
