import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { ADMIN_AGREEMENTS_ENDPOINT } from './agreement-families';
import { fetchAgreementVersions, type AgreementVersion } from './agreement-versions';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet },
}));

const RECORD: AgreementVersion = {
  id: '6f1d3c1e-0b1a-4c55-9d0e-2a4f5b6c7d8e',
  key: 'eu-b2c-terms',
  type: 'terms_and_conditions',
  version: 3,
  publishedAt: '2026-11-01T00:00:00.000Z',
  current: true,
};

const WINDOW = { page: 1, limit: 20, total: 1, totalPages: 1 };

function paginatedBody(items: unknown[]) {
  return { items, meta: { pagination: WINDOW } };
}

function rejectWithStatus(status: number): void {
  const axiosError = new AxiosError(`Request failed with status code ${status}`);
  axiosError.response = {
    status,
    statusText: '',
    data: '',
    headers: {},
    config: axiosError.config ?? ({} as never),
  };
  mockedGet.mockRejectedValueOnce(axiosError);
}

async function expectApiError(promise: Promise<unknown>, kind: string, message: string) {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).kind).toBe(kind);
  expect((error as ApiError).message).toBe(message);
}

beforeEach(() => {
  mockedGet.mockReset();
});

describe('fetchAgreementVersions', () => {
  it('requests the encoded key versions path with the page and limit', async () => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([RECORD]) });

    await expect(fetchAgreementVersions('a/b c', 2, 50)).resolves.toEqual({
      records: [RECORD],
      pagination: WINDOW,
    });
    expect(mockedGet).toHaveBeenCalledWith(
      `${ADMIN_AGREEMENTS_ENDPOINT}/${encodeURIComponent('a/b c')}/versions`,
      { params: { page: 2, limit: 50 } },
    );
  });

  it('rejects a record without the current flag as an invalid payload', async () => {
    const malformed: Record<string, unknown> = { ...RECORD };
    delete malformed.current;
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([malformed]) });

    await expectApiError(
      fetchAgreementVersions('eu-b2c-terms', 1, 20),
      'invalid-payload',
      'Response contains a malformed agreement version.',
    );
  });

  it('turns an HTTP failure into a request-failed error', async () => {
    rejectWithStatus(404);

    await expectApiError(
      fetchAgreementVersions('eu-b2c-terms', 1, 20),
      'request-failed',
      'Request failed with status 404.',
    );
  });
});
