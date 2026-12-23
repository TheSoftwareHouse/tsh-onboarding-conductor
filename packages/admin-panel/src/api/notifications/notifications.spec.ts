import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchUndeliveredNotifications,
  resendAllUndeliveredNotifications,
  resendUndeliveredNotification,
  UNDELIVERED_NOTIFICATIONS_ENDPOINT,
} from './notifications';

const { mockedGet, mockedPost } = vi.hoisted(() => ({ mockedGet: vi.fn(), mockedPost: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet, post: mockedPost },
}));

const EVENT_ID = '5f0c2b1e-0000-4000-8000-000000000001';
const ITEM = {
  eventId: EVENT_ID,
  type: 'onboarding.state_changed',
  record: { type: 'onboarding', id: 'ob-1' },
  reason: 'delivery_failed',
  lastAttemptedAt: '2026-12-21T10:00:00.000Z',
  attempts: 5,
};

function axiosFailure(status: number, data?: unknown): AxiosError {
  const axiosError = new AxiosError(`Request failed with status code ${status}`);
  axiosError.response = { status, data } as AxiosError['response'];
  return axiosError;
}

beforeEach(() => {
  mockedGet.mockReset();
  mockedPost.mockReset();
});

describe('fetchUndeliveredNotifications', () => {
  it('requests the page and returns the parsed records with their window', async () => {
    const pagination = { page: 1, limit: 100, total: 1, totalPages: 1 };
    mockedGet.mockResolvedValueOnce({
      data: { items: [{ ...ITEM, extra: 'dropped' }], meta: { pagination } },
    });

    await expect(fetchUndeliveredNotifications({ page: 1, limit: 100 })).resolves.toEqual({
      records: [ITEM],
      pagination,
    });
    expect(mockedGet).toHaveBeenCalledWith(UNDELIVERED_NOTIFICATIONS_ENDPOINT, {
      params: { page: 1, limit: 100 },
    });
  });

  it('accepts a notification with no recorded attempt time', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        items: [{ ...ITEM, lastAttemptedAt: null }],
        meta: { pagination: { page: 1, limit: 100, total: 1, totalPages: 1 } },
      },
    });

    const page = await fetchUndeliveredNotifications({ page: 1, limit: 100 });

    expect(page.records[0].lastAttemptedAt).toBeNull();
  });

  it('accepts an unsent business notification', async () => {
    const unsent = {
      ...ITEM,
      record: { type: 'business', id: 'biz-1' },
      reason: 'no_address',
      lastAttemptedAt: null,
      attempts: 0,
    };
    mockedGet.mockResolvedValueOnce({
      data: {
        items: [unsent],
        meta: { pagination: { page: 1, limit: 100, total: 1, totalPages: 1 } },
      },
    });

    const page = await fetchUndeliveredNotifications({ page: 1, limit: 100 });

    expect(page.records).toEqual([unsent]);
  });

  it('rejects a malformed payload', async () => {
    mockedGet.mockResolvedValueOnce({ data: { items: [{ eventId: 1 }] } });

    await expect(fetchUndeliveredNotifications({ page: 1, limit: 100 })).rejects.toMatchObject({
      message: 'Response contains a malformed notification.',
    });
  });

  it('maps a 403 to the role message naming the notifications', async () => {
    mockedGet.mockRejectedValueOnce(axiosFailure(403));

    await expect(fetchUndeliveredNotifications({ page: 1, limit: 100 })).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('undelivered notifications'),
    });
  });
});

describe('resendUndeliveredNotification', () => {
  it('posts to the notification resend path and returns the outcome', async () => {
    const result = { eventId: EVENT_ID, delivered: false, lastAttemptedAt: ITEM.lastAttemptedAt };
    mockedPost.mockResolvedValueOnce({ data: result });

    await expect(resendUndeliveredNotification(EVENT_ID)).resolves.toEqual(result);
    expect(mockedPost).toHaveBeenCalledWith(
      `${UNDELIVERED_NOTIFICATIONS_ENDPOINT}/${EVENT_ID}/resend`,
    );
  });

  it('names the missing general notification address on its 409', async () => {
    mockedPost.mockRejectedValueOnce(axiosFailure(409, { code: 'NOTIFICATION_ADDRESS_NOT_SET' }));

    await expect(resendUndeliveredNotification(EVENT_ID)).rejects.toMatchObject({
      status: 409,
      message: 'No general notification address is set.',
    });
  });

  it('rejects a failed request with its status', async () => {
    mockedPost.mockRejectedValueOnce(axiosFailure(404));

    await expect(resendUndeliveredNotification(EVENT_ID)).rejects.toMatchObject({ status: 404 });
  });
});

describe('resendAllUndeliveredNotifications', () => {
  it('posts to the resend path and returns the counts and what is still undelivered', async () => {
    const result = { attempted: 2, delivered: 1, stillUndelivered: [ITEM] };
    mockedPost.mockResolvedValueOnce({ data: result });

    await expect(resendAllUndeliveredNotifications()).resolves.toEqual(result);
    expect(mockedPost).toHaveBeenCalledWith(`${UNDELIVERED_NOTIFICATIONS_ENDPOINT}/resend`);
  });

  it('rejects a malformed answer', async () => {
    mockedPost.mockResolvedValueOnce({ data: { attempted: 'two' } });

    await expect(resendAllUndeliveredNotifications()).rejects.toMatchObject({
      message: 'Response contains a malformed notification.',
    });
  });
});
