import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSigningSecret,
  revealSigningSecret,
  rotateSigningSecret,
  SIGNING_SECRET_ENDPOINT,
} from './signing-secret';

const { mockedGet, mockedPost } = vi.hoisted(() => ({ mockedGet: vi.fn(), mockedPost: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet, post: mockedPost },
}));

const METADATA = {
  createdAt: '2026-12-01T10:00:00.000Z',
  rotatedAt: null,
  previousExpiresAt: null,
};

function axiosFailure(status: number): AxiosError {
  const axiosError = new AxiosError(`Request failed with status code ${status}`);
  axiosError.response = { status, data: undefined } as AxiosError['response'];
  return axiosError;
}

beforeEach(() => {
  mockedGet.mockReset();
  mockedPost.mockReset();
});

describe('fetchSigningSecret', () => {
  it('requests the signing-secret path and returns the parsed metadata', async () => {
    mockedGet.mockResolvedValueOnce({ data: { ...METADATA, extra: 'dropped' } });

    await expect(fetchSigningSecret()).resolves.toEqual(METADATA);
    expect(mockedGet).toHaveBeenCalledWith(SIGNING_SECRET_ENDPOINT);
  });

  it.each([{ createdAt: 1 }, {}, null])('rejects a malformed payload %j', async (data) => {
    mockedGet.mockResolvedValueOnce({ data });

    await expect(fetchSigningSecret()).rejects.toMatchObject({
      message: 'Response contains a malformed signing secret.',
    });
  });

  it('maps a 403 to the role message naming the secret', async () => {
    mockedGet.mockRejectedValueOnce(axiosFailure(403));

    await expect(fetchSigningSecret()).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('the signing secret'),
    });
  });
});

describe('revealSigningSecret', () => {
  it('posts to the reveal path and returns the value and window', async () => {
    mockedPost.mockResolvedValueOnce({
      data: { secret: 'whsec_abc', previousExpiresAt: '2026-12-02T10:00:00.000Z' },
    });

    await expect(revealSigningSecret()).resolves.toEqual({
      secret: 'whsec_abc',
      previousExpiresAt: '2026-12-02T10:00:00.000Z',
    });
    expect(mockedPost).toHaveBeenCalledWith(`${SIGNING_SECRET_ENDPOINT}/reveal`);
  });

  it('rejects a malformed answer', async () => {
    mockedPost.mockResolvedValueOnce({ data: { previousExpiresAt: null } });

    await expect(revealSigningSecret()).rejects.toMatchObject({
      message: 'Response contains a malformed signing secret.',
    });
  });

  it('rejects a failed request with its status', async () => {
    mockedPost.mockRejectedValueOnce(axiosFailure(500));

    await expect(revealSigningSecret()).rejects.toMatchObject({ status: 500 });
  });
});

describe('rotateSigningSecret', () => {
  it('posts to the rotate path and returns the new metadata', async () => {
    const rotated = {
      createdAt: METADATA.createdAt,
      rotatedAt: '2026-12-03T10:00:00.000Z',
      previousExpiresAt: '2026-12-04T10:00:00.000Z',
    };
    mockedPost.mockResolvedValueOnce({ data: rotated });

    await expect(rotateSigningSecret()).resolves.toEqual(rotated);
    expect(mockedPost).toHaveBeenCalledWith(`${SIGNING_SECRET_ENDPOINT}/rotate`);
  });

  it('rejects a malformed answer', async () => {
    mockedPost.mockResolvedValueOnce({ data: {} });

    await expect(rotateSigningSecret()).rejects.toMatchObject({
      message: 'Response contains a malformed signing secret.',
    });
  });
});
