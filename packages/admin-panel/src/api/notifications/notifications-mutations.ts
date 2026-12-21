import { mutationOptions } from '@/services/query-client/mutation-options';
import { resendAllUndeliveredNotifications, resendUndeliveredNotification } from './notifications';
import { notificationsQueries } from './notifications-queries';

const refreshNotifications = () => [notificationsQueries.all()] as const;

/**
 * Sibling module to `notifications.ts` on purpose, so `vi.mock('@/api/notifications/notifications')`
 * still intercepts the cross-module `mutationFn` calls. Both refetch the list before the caller's
 * own `onSuccess` runs, because a failed attempt leaves its notification listed.
 */
export const notificationsMutations = {
  resend: () =>
    mutationOptions({
      mutationFn: (eventId: string) => resendUndeliveredNotification(eventId),
      meta: { awaits: refreshNotifications },
    }),
  resendAll: () =>
    mutationOptions({
      mutationFn: () => resendAllUndeliveredNotifications(),
      meta: { awaits: refreshNotifications },
    }),
};
