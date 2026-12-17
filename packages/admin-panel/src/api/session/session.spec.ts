import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import { ADMIN_SESSION_ENDPOINT, fetchAdminSession } from './session';
import { sessionQueries } from './session-queries';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({ httpClient: { get: mockedGet } }));

const MEMBER_SESSION = {
  userId: 'user-1',
  email: 'anna@tsh.io',
  platformRole: null,
  organizationId: 'org-1',
  organizationRole: 'manager',
  permissions: ['workflow:read', 'workflow:publish'],
  passwordChangeRequired: false,
};

beforeEach(() => {
  mockedGet.mockReset();
});

describe('fetchAdminSession', () => {
  it('reads the session from the engine endpoint', async () => {
    mockedGet.mockResolvedValue({ data: MEMBER_SESSION });

    await expect(fetchAdminSession()).resolves.toEqual(MEMBER_SESSION);
    expect(mockedGet).toHaveBeenCalledWith(ADMIN_SESSION_ENDPOINT);
  });

  it('accepts the shape the engine sends with auth off, where every identity field is null', async () => {
    const authOff = { ...MEMBER_SESSION, userId: null, email: null, organizationId: null };
    mockedGet.mockResolvedValue({ data: { ...authOff, organizationRole: null } });

    await expect(fetchAdminSession()).resolves.toMatchObject({
      userId: null,
      organizationRole: null,
    });
  });

  it('rejects a payload with an unknown organization role', async () => {
    mockedGet.mockResolvedValue({ data: { ...MEMBER_SESSION, organizationRole: 'boss' } });

    await expect(fetchAdminSession()).rejects.toMatchObject({ kind: 'invalid-payload' });
  });

  it('turns a failed request into an ApiError carrying the status', async () => {
    const response = { status: 401, data: { code: 'ADMIN_SESSION_REQUIRED' } };
    mockedGet.mockRejectedValue(
      new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', undefined, undefined, response as never),
    );

    const failure = await fetchAdminSession().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 401 });
  });
});

describe('sessionQueries', () => {
  it('nests the current key under the domain key', () => {
    expect(sessionQueries.all()).toEqual(['session']);
    expect(sessionQueries.current().queryKey).toEqual(['session', 'current']);
  });
});
