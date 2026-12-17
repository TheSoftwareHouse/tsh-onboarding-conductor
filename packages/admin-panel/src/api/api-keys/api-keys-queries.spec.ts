import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listApiKeys } from './api-keys';
import { apiKeysQueries } from './api-keys-queries';

vi.mock('./api-keys', () => ({ listApiKeys: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('apiKeysQueries', () => {
  it('keys the list by organization under the shared prefix', () => {
    expect(apiKeysQueries.list('org-1').queryKey).toEqual([
      ...apiKeysQueries.all(),
      'list',
      'org-1',
    ]);
  });

  it('reads the list across the module boundary', async () => {
    await apiKeysQueries.list('org-1').queryFn?.({
      client: undefined as never,
      queryKey: [] as never,
      signal: undefined as never,
      meta: undefined,
    });

    expect(listApiKeys).toHaveBeenCalledWith('org-1');
  });
});
