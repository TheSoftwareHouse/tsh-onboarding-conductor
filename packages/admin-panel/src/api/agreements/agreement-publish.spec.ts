import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { ADMIN_AGREEMENTS_ENDPOINT } from './agreement-families';
import {
  publishAgreement,
  readVersionMismatch,
  type PublishedAgreement,
} from './agreement-publish';

const { mockedPost } = vi.hoisted(() => ({ mockedPost: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { post: mockedPost },
}));

const INPUT = { key: 'eu-b2c-terms', type: 'terms_and_conditions', expectedVersion: 2 } as const;

const PUBLISHED: PublishedAgreement = {
  id: '6f1d3c1e-0b1a-4c55-9d0e-2a4f5b6c7d8e',
  key: 'eu-b2c-terms',
  type: 'terms_and_conditions',
  version: 2,
  publishedAt: '2026-12-07T00:00:00.000Z',
};

function rejectWithStatus(status: number, data: unknown = ''): void {
  const axiosError = new AxiosError(`Request failed with status code ${status}`);
  axiosError.response = {
    status,
    statusText: '',
    data,
    headers: {},
    config: axiosError.config ?? ({} as never),
  };
  mockedPost.mockRejectedValueOnce(axiosError);
}

async function catchError(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

beforeEach(() => {
  mockedPost.mockReset();
});

describe('publishAgreement', () => {
  it('posts the body as given and returns the parsed version', async () => {
    mockedPost.mockResolvedValueOnce({ data: PUBLISHED });

    await expect(publishAgreement(INPUT)).resolves.toEqual(PUBLISHED);
    expect(mockedPost).toHaveBeenCalledWith(ADMIN_AGREEMENTS_ENDPOINT, INPUT);
  });

  it('rejects a malformed payload as invalid-payload', async () => {
    mockedPost.mockResolvedValueOnce({ data: { ...PUBLISHED, version: 'two' } });

    const error = await catchError(publishAgreement(INPUT));

    expect(error.kind).toBe('invalid-payload');
    expect(error.message).toBe('Response contains a malformed published agreement.');
  });

  it('keeps the code, status and detail fields of a 409 on the ApiError', async () => {
    const body = {
      code: 'AGREEMENT_VERSION_MISMATCH',
      message: 'AGREEMENT_VERSION_MISMATCH',
      key: 'eu-b2c-terms',
      expectedVersion: 2,
      currentVersion: 2,
    };
    rejectWithStatus(409, body);

    const error = await catchError(publishAgreement(INPUT));

    expect(error.status).toBe(409);
    expect(error.code).toBe('AGREEMENT_VERSION_MISMATCH');
    expect(error.body).toEqual(body);
    expect(readVersionMismatch(error)).toEqual({
      key: 'eu-b2c-terms',
      expectedVersion: 2,
      currentVersion: 2,
    });
  });
});

describe('readVersionMismatch', () => {
  it('returns null for another failure', async () => {
    rejectWithStatus(409, { code: 'AGREEMENT_TYPE_MISMATCH' });

    expect(readVersionMismatch(await catchError(publishAgreement(INPUT)))).toBeNull();
  });
});
