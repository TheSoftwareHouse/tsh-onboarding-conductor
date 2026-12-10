import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import {
  ADMIN_AGREEMENTS_ENDPOINT,
  AGREEMENT_TYPES,
  fetchAgreementFamilies,
  type AgreementFamily,
  type AgreementFamilyQueryFilters,
} from './agreement-families';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet },
}));

const RECORD: AgreementFamily = {
  key: 'eu-b2c-terms',
  type: 'terms_and_conditions',
  currentVersion: 3,
  versionCount: 3,
  usedByCount: 6,
  lastPublishedAt: '2026-11-01T00:00:00.000Z',
};

const FILTERS: AgreementFamilyQueryFilters = { page: 1, limit: 20, search: null, type: null };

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

describe('fetchAgreementFamilies', () => {
  it('requests the agreements root with the filters and returns records and window', async () => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([RECORD]) });

    await expect(fetchAgreementFamilies(FILTERS)).resolves.toEqual({
      records: [RECORD],
      pagination: WINDOW,
    });
    expect(mockedGet).toHaveBeenCalledWith(ADMIN_AGREEMENTS_ENDPOINT, { params: FILTERS });
  });

  it('forwards search and type', async () => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([]) });
    const filters = { ...FILTERS, search: 'terms', type: 'privacy_notice' } as const;

    await fetchAgreementFamilies(filters);

    expect(mockedGet).toHaveBeenCalledWith(ADMIN_AGREEMENTS_ENDPOINT, { params: filters });
  });

  it.each(AGREEMENT_TYPES)('accepts the %s type', async (type) => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([{ ...RECORD, type }]) });

    const { records } = await fetchAgreementFamilies(FILTERS);

    expect(records[0].type).toBe(type);
  });

  it('accepts a family with nothing published', async () => {
    const record = { ...RECORD, currentVersion: null, lastPublishedAt: null };
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([record]) });

    await expect(fetchAgreementFamilies(FILTERS)).resolves.toMatchObject({ records: [record] });
  });

  it('rejects an unknown type as an invalid payload', async () => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([{ ...RECORD, type: 'other' }]) });

    await expectApiError(
      fetchAgreementFamilies(FILTERS),
      'invalid-payload',
      'Response contains a malformed agreement family.',
    );
  });

  it('rejects a record missing a required field as an invalid payload', async () => {
    const malformed: Record<string, unknown> = { ...RECORD };
    delete malformed.key;
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([malformed]) });

    await expectApiError(
      fetchAgreementFamilies(FILTERS),
      'invalid-payload',
      'Response contains a malformed agreement family.',
    );
  });

  it('turns an HTTP failure into a request-failed error', async () => {
    rejectWithStatus(500);

    await expectApiError(
      fetchAgreementFamilies(FILTERS),
      'request-failed',
      'Request failed with status 500.',
    );
  });

  it('names the agreements resource for a 403', async () => {
    rejectWithStatus(403);

    await expectApiError(
      fetchAgreementFamilies(FILTERS),
      'request-failed',
      'Your role in the active organization does not allow viewing agreements.',
    );
  });
});
