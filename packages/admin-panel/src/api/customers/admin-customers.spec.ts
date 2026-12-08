import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_CUSTOMERS_ENDPOINT, fetchAdminCustomers } from './admin-customers';
import { ApiError } from '@/services/api/api-error';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet },
}));

const WINDOW = { page: 1, limit: 20, total: 2, totalPages: 1 };

const WITH_ONBOARDING = {
  id: '11111111-1111-4111-8111-111111111111',
  externalId: 'ext-1',
  createdAt: '2026-07-01T00:00:00.000Z',
  latestOnboarding: {
    id: '22222222-2222-4222-8222-222222222222',
    status: 'approved',
    createdAt: '2026-07-02T00:00:00.000Z',
  },
};

const WITHOUT_ONBOARDING = {
  id: '33333333-3333-4333-8333-333333333333',
  externalId: null,
  createdAt: '2026-07-03T00:00:00.000Z',
  latestOnboarding: null,
};

function body(items: unknown[]) {
  return { data: { items, meta: { pagination: WINDOW } } };
}

beforeEach(() => {
  mockedGet.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchAdminCustomers', () => {
  it('requests the customers endpoint with the filters, search included when set', async () => {
    mockedGet.mockResolvedValueOnce(body([]));

    await fetchAdminCustomers({ page: 2, limit: 20, search: 'ext' });

    expect(mockedGet).toHaveBeenCalledWith(ADMIN_CUSTOMERS_ENDPOINT, {
      params: { page: 2, limit: 20, search: 'ext' },
    });
  });

  it('hands a null search to axios, which drops it from the query string', async () => {
    mockedGet.mockResolvedValueOnce(body([]));

    await fetchAdminCustomers({ page: 1, limit: 20, search: null });

    const [, config] = mockedGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(config.params.search).toBeNull();
  });

  it('projects a customer with and without a latest onboarding', async () => {
    mockedGet.mockResolvedValueOnce(body([WITH_ONBOARDING, WITHOUT_ONBOARDING]));

    await expect(fetchAdminCustomers({ page: 1, limit: 20, search: null })).resolves.toEqual({
      records: [WITH_ONBOARDING, WITHOUT_ONBOARDING],
      pagination: WINDOW,
    });
  });

  it('drops unexpected extra fields', async () => {
    mockedGet.mockResolvedValueOnce(body([{ ...WITHOUT_ONBOARDING, organizationId: 'x' }]));

    const { records } = await fetchAdminCustomers({ page: 1, limit: 20, search: null });

    expect(records).toEqual([WITHOUT_ONBOARDING]);
  });

  it('keeps an unknown status, so one new status does not fail the page', async () => {
    const unknown = {
      ...WITH_ONBOARDING,
      latestOnboarding: { ...WITH_ONBOARDING.latestOnboarding, status: 'bogus' },
    };
    mockedGet.mockResolvedValueOnce(body([unknown]));

    const { records } = await fetchAdminCustomers({ page: 1, limit: 20, search: null });

    expect(records).toEqual([unknown]);
  });

  it.each([
    [
      'an empty status',
      [
        {
          ...WITH_ONBOARDING,
          latestOnboarding: { ...WITH_ONBOARDING.latestOnboarding, status: '' },
        },
      ],
    ],
    ['a missing id', [{ ...WITHOUT_ONBOARDING, id: undefined }]],
    ['a non-array items', 'nope'],
  ])('rejects %s as an invalid payload', async (_label, items) => {
    mockedGet.mockResolvedValueOnce(body(items as unknown[]));

    const error = await fetchAdminCustomers({ page: 1, limit: 20, search: null }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('invalid-payload');
  });

  it('wraps a transport failure in an ApiError', async () => {
    mockedGet.mockRejectedValueOnce(new Error('boom'));

    await expect(fetchAdminCustomers({ page: 1, limit: 20, search: null })).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
