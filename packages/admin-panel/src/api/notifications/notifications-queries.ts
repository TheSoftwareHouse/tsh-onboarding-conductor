import { queryOptions } from '@tanstack/react-query';
import { fetchUndeliveredNotifications, type UndeliveredNotificationsQuery } from './notifications';

/** Sibling module to `notifications.ts` on purpose, so `vi.mock('@/api/notifications/notifications')` still intercepts `list`'s cross-module `queryFn` call. */
export const notificationsQueries = {
  all: () => ['notifications'] as const,
  lists: () => [...notificationsQueries.all(), 'list'] as const,
  list: (query: UndeliveredNotificationsQuery) =>
    queryOptions({
      queryKey: [...notificationsQueries.lists(), query],
      queryFn: () => fetchUndeliveredNotifications(query),
    }),
};
