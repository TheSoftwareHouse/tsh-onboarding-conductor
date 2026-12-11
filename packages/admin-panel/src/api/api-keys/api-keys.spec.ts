import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { createApiKey, listApiKeys, revokeApiKey } from './api-keys';

const { mockedFetch } = vi.hoisted(() => ({ mockedFetch: vi.fn() }));

vi.mock('@/services/auth/auth-client', () => ({
  authClient: { $fetch: mockedFetch },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('api-keys', () => {
  it('asks the engine for the organization keys newest first, without any extra field, even a key', async () => {
    mockedFetch.mockResolvedValue({
      data: {
        apiKeys: [
          {
            id: 'new',
            name: 'New',
            start: 'osk_b',
            enabled: true,
            createdAt: '2026-02-01T00:00:00.000Z',
            hash: 'y',
            key: 'osk_leaked',
          },
          {
            id: 'old',
            name: 'Old',
            start: 'osk_a',
            enabled: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            hash: 'x',
          },
        ],
        total: 2,
      },
      error: null,
    });

    const keys = await listApiKeys('org-1');

    expect(mockedFetch).toHaveBeenCalledWith('/api-key/list', {
      method: 'GET',
      query: {
        organizationId: 'org-1',
        configId: 'organization',
        sortBy: 'createdAt',
        sortDirection: 'desc',
      },
    });
    expect(keys.map((key) => key.id)).toEqual(['new', 'old']);
    expect(keys[0]).not.toHaveProperty('key');
    expect(keys[0]).toEqual({
      id: 'new',
      name: 'New',
      start: 'osk_b',
      enabled: true,
      createdAt: new Date('2026-02-01'),
    });
  });

  it('creates a key and returns the plain value to the caller', async () => {
    const createdAt = new Date('2026-03-01');
    mockedFetch.mockResolvedValue({
      data: {
        id: 'k-1',
        name: 'CI',
        start: 'osk_c',
        enabled: true,
        createdAt: createdAt.toISOString(),
        key: 'osk_secret',
        hash: 'z',
      },
      error: null,
    });

    await expect(createApiKey('org-1', 'CI')).resolves.toEqual({
      id: 'k-1',
      name: 'CI',
      start: 'osk_c',
      enabled: true,
      createdAt,
      key: 'osk_secret',
    });
    expect(mockedFetch).toHaveBeenCalledWith('/api-key/create', {
      method: 'POST',
      body: { configId: 'organization', organizationId: 'org-1', name: 'CI' },
    });
  });

  it('names the configuration on revoke, which the engine requires', async () => {
    mockedFetch.mockResolvedValue({ data: { success: true }, error: null });

    await revokeApiKey('k-1');

    expect(mockedFetch).toHaveBeenCalledWith('/api-key/delete', {
      method: 'POST',
      body: { keyId: 'k-1', configId: 'organization' },
    });
  });

  it('turns a refusal into an ApiError carrying its status and code', async () => {
    mockedFetch.mockResolvedValue({
      data: null,
      error: { message: 'Not allowed', status: 403, code: 'INSUFFICIENT_API_KEY_PERMISSIONS' },
    });

    const failure = await revokeApiKey('k-1').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 403, code: 'INSUFFICIENT_API_KEY_PERMISSIONS' });
  });
});
