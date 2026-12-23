import type { ReactElement } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { notificationsMutations } from '@/api/notifications/notifications-mutations';
import type { UndeliveredNotification } from '@/api/notifications/notifications';
import { Button } from '@/components/ui/Button/Button';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDateTime, NOT_SET } from '@/lib/format-date-time';
import { useAccess } from '@/lib/use-access';

export interface UndeliveredNotificationsTableProps {
  notifications: readonly UndeliveredNotification[];
}

function lastAttemptCell(notification: UndeliveredNotification): string {
  if (notification.reason === 'no_address') return 'No address set';
  return notification.lastAttemptedAt === null
    ? NOT_SET
    : formatDateTime(notification.lastAttemptedAt);
}

/** The notifications the Conductor gave up delivering, each with a Resend action for those who may. */
export function UndeliveredNotificationsTable({
  notifications,
}: UndeliveredNotificationsTableProps): ReactElement {
  const canResend = useAccess().can('notification:resend');
  const resend = useMutation(notificationsMutations.resend());

  const handleResend = (eventId: string): void => {
    resend.mutate(eventId, {
      onSuccess: (result) => {
        if (result.delivered) {
          showSuccessToast('Notification delivered');
        } else {
          showErrorToast('Notification not delivered', 'It stays on the list.');
        }
      },
      onError: (error) => showErrorToast('Notification not resent', error.message),
    });
  };

  return (
    <Table caption="Undelivered notifications">
      <thead>
        <tr>
          <Th>Event ID</Th>
          <Th>Type</Th>
          <Th>Record</Th>
          <Th>Last attempt</Th>
          <Th>Attempts</Th>
          {canResend ? (
            <Th align="end">
              <span className="sr-only">Actions</span>
            </Th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {notifications.map((notification) => {
          const resending = resend.isPending && resend.variables === notification.eventId;
          return (
            <tr key={notification.eventId}>
              <Td variant="mono">{notification.eventId}</Td>
              <Td variant="mono">{notification.type}</Td>
              <Td variant="mono">
                {notification.record.type === 'onboarding' ? (
                  <Link to={ADMIN_ROUTES.onboardings.details(notification.record.id)}>
                    {notification.record.id}
                  </Link>
                ) : (
                  notification.record.id
                )}
              </Td>
              <Td variant="nowrap">{lastAttemptCell(notification)}</Td>
              <Td variant="nowrap">{notification.attempts}</Td>
              {canResend ? (
                <Td variant="end">
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Resend ${notification.eventId}`}
                    disabled={resend.isPending}
                    onClick={() => handleResend(notification.eventId)}
                  >
                    {resending ? 'Resending…' : 'Resend'}
                  </Button>
                </Td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
