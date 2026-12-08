import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { ADMIN_AGREEMENTS_ENDPOINT } from './agreement-families';
import { fetchAgreementWorkflows, type AgreementWorkflow } from './agreement-workflows';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet },
}));

const RECORD: AgreementWorkflow = {
  workflowId: 'kyc-basic',
  name: 'KYC Basic',
  revisions: [
    { version: 1, status: 'published', step: 'accept-terms' },
    { version: 2, status: 'draft', step: null },
  ],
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

describe('fetchAgreementWorkflows', () => {
  it('requests the encoded key workflows path with the page and limit', async () => {
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([RECORD]) });

    await expect(fetchAgreementWorkflows('a/b c', 2, 50)).resolves.toEqual({
      records: [RECORD],
      pagination: WINDOW,
    });
    expect(mockedGet).toHaveBeenCalledWith(
      `${ADMIN_AGREEMENTS_ENDPOINT}/${encodeURIComponent('a/b c')}/workflows`,
      { params: { page: 2, limit: 50 } },
    );
  });

  it('accepts a null name', async () => {
    const record = { ...RECORD, name: null };
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([record]) });

    await expect(fetchAgreementWorkflows('k', 1, 20)).resolves.toMatchObject({ records: [record] });
  });

  it('rejects an unknown revision status as an invalid payload', async () => {
    const record = { ...RECORD, revisions: [{ version: 1, status: 'retired', step: null }] };
    mockedGet.mockResolvedValueOnce({ data: paginatedBody([record]) });

    await expectApiError(
      fetchAgreementWorkflows('k', 1, 20),
      'invalid-payload',
      'Response contains a malformed agreement workflow.',
    );
  });

  it('turns an HTTP failure into a request-failed error', async () => {
    rejectWithStatus(500);

    await expectApiError(
      fetchAgreementWorkflows('k', 1, 20),
      'request-failed',
      'Request failed with status 500.',
    );
  });
});
