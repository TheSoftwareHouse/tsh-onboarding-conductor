import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchOrganizationSettings,
  LOCAL_RECORD_VALUES,
  ORGANIZATION_SETTINGS_ENDPOINT,
  updateOrganizationSettings,
} from './organization-settings';

const { mockedGet, mockedPatch } = vi.hoisted(() => ({ mockedGet: vi.fn(), mockedPatch: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet, patch: mockedPatch },
}));

function axiosFailure(status: number, data?: unknown): AxiosError {
  const axiosError = new AxiosError(`Request failed with status code ${status}`);
  axiosError.response = { status, data } as AxiosError['response'];
  return axiosError;
}

beforeEach(() => {
  mockedGet.mockReset();
  mockedPatch.mockReset();
});

describe('LOCAL_RECORD_VALUES', () => {
  it('offers the two values the engine defines', () => {
    expect(LOCAL_RECORD_VALUES).toEqual(['full', 'essentials']);
  });
});

describe('fetchOrganizationSettings', () => {
  it('requests the settings path and returns the parsed value', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { localRecord: 'essentials', generalNotificationUrl: 'https://hooks.example.com/a' },
    });

    await expect(fetchOrganizationSettings()).resolves.toEqual({
      localRecord: 'essentials',
      generalNotificationUrl: 'https://hooks.example.com/a',
    });
    expect(mockedGet).toHaveBeenCalledWith(ORGANIZATION_SETTINGS_ENDPOINT);
  });

  it('reads an unset address as null and drops fields the panel does not render', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { localRecord: 'full', generalNotificationUrl: null, extra: 'nope' },
    });

    await expect(fetchOrganizationSettings()).resolves.toEqual({
      localRecord: 'full',
      generalNotificationUrl: null,
    });
  });

  it.each([
    { localRecord: 'everything', generalNotificationUrl: null },
    { localRecord: 'full' },
    {},
    null,
  ])('rejects a malformed payload %j', async (data) => {
    mockedGet.mockResolvedValueOnce({ data });

    await expect(fetchOrganizationSettings()).rejects.toMatchObject({
      message: 'Response contains malformed organization settings.',
    });
  });

  it.each([
    [401, 'Your session is no longer accepted by the engine. Sign in again.'],
    [403, 'Your role in the active organization does not allow viewing organization settings.'],
    [500, 'Request failed with status 500.'],
  ])('maps a %i response to operator copy', async (status, message) => {
    mockedGet.mockRejectedValueOnce(axiosFailure(status));

    await expect(fetchOrganizationSettings()).rejects.toMatchObject({
      message,
    });
  });
});

describe('updateOrganizationSettings', () => {
  it('patches the settings path with the chosen value and returns the answer', async () => {
    mockedPatch.mockResolvedValueOnce({
      data: { localRecord: 'essentials', generalNotificationUrl: null },
    });

    await expect(updateOrganizationSettings({ localRecord: 'essentials' })).resolves.toEqual({
      localRecord: 'essentials',
      generalNotificationUrl: null,
    });
    expect(mockedPatch).toHaveBeenCalledWith(ORGANIZATION_SETTINGS_ENDPOINT, {
      localRecord: 'essentials',
    });
  });

  it('sends only the address when only the address changes, and null clears it', async () => {
    mockedPatch.mockResolvedValueOnce({
      data: { localRecord: 'full', generalNotificationUrl: null },
    });

    await updateOrganizationSettings({ generalNotificationUrl: null });

    expect(mockedPatch).toHaveBeenCalledWith(ORGANIZATION_SETTINGS_ENDPOINT, {
      generalNotificationUrl: null,
    });
  });

  it('names an invalid address in the error', async () => {
    mockedPatch.mockRejectedValueOnce(axiosFailure(400, { code: 'INVALID_NOTIFICATION_ADDRESS' }));

    await expect(
      updateOrganizationSettings({ generalNotificationUrl: 'nope' }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_NOTIFICATION_ADDRESS',
      message: 'The notification address is not a valid URL.',
    });
  });

  it('rejects a malformed answer', async () => {
    mockedPatch.mockResolvedValueOnce({ data: { localRecord: 'nope' } });

    await expect(updateOrganizationSettings({ localRecord: 'full' })).rejects.toMatchObject({
      message: 'Response contains malformed organization settings.',
    });
  });

  it('rejects a 400 in the engine validation shape with an ApiError carrying the status', async () => {
    mockedPatch.mockRejectedValueOnce(
      axiosFailure(400, {
        statusCode: 400,
        message: ['localRecord must be one of the following values: full, essentials'],
        error: 'Bad Request',
      }),
    );

    await expect(updateOrganizationSettings({ localRecord: 'full' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('maps a 403 to the role message', async () => {
    mockedPatch.mockRejectedValueOnce(axiosFailure(403, { code: 'ADMIN_PERMISSION_MISSING' }));

    await expect(updateOrganizationSettings({ localRecord: 'full' })).rejects.toMatchObject({
      message: expect.stringContaining('organization settings'),
    });
  });
});
