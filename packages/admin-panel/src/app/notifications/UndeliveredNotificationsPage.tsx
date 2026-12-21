import { useState, type ReactElement, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { notificationsQueries } from '@/api/notifications/notifications-queries';
import type { AdminPageProps } from '@/lib/admin-page';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Loader } from '@/components/ui/Loader/Loader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { TableResults } from '@/components/ui/TableResults/TableResults';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from '@/lib/pagination';
import { ResendAllDialog } from './components/ResendAllDialog/ResendAllDialog';
import { UndeliveredNotificationsTable } from './components/UndeliveredNotificationsTable/UndeliveredNotificationsTable';

function UndeliveredNotificationsContent({ eyebrow, title }: AdminPageProps): ReactElement {
  const [page, setPage] = useState(DEFAULT_PAGE);
  const [confirmingResendAll, setConfirmingResendAll] = useState(false);
  const { data, isPending, isError, error, refetch } = useQuery(
    notificationsQueries.list({ page, limit: DEFAULT_PAGE_SIZE }),
  );

  const pagination = isPending || isError ? null : (data?.pagination ?? null);
  const records = data?.records ?? [];

  let state: ReactNode;
  let statusMessage: string | null = null;

  if (isPending) {
    state = <Loader label="Loading the undelivered notifications…" />;
  } else if (isError) {
    state = (
      <LoadFailure
        error={error}
        subject="the undelivered notifications"
        onRetry={() => refetch()}
      />
    );
  } else if (records.length === 0 || pagination === null) {
    state =
      pagination !== null && pagination.total > 0 ? (
        <EmptyState kind="noMatch" title="No notifications on this page" />
      ) : (
        <EmptyState title="No undelivered notifications" />
      );
  } else {
    const from = (pagination.page - 1) * pagination.limit + 1;
    const to = Math.min(pagination.page * pagination.limit, pagination.total);
    statusMessage = `Showing ${from}–${to} of ${pagination.total} notifications.`;
  }

  const hasUndelivered = pagination !== null && pagination.total > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader eyebrow={eyebrow} title={title}>
        {hasUndelivered ? (
          <PermissionGate requires="notification:resend" fallback="hidden">
            <Button variant="outline" onClick={() => setConfirmingResendAll(true)}>
              Resend all
            </Button>
          </PermissionGate>
        ) : null}
      </PageHeader>
      <TableResults
        statusMessage={statusMessage}
        regionLabel="Undelivered notifications"
        paginationLabel="Undelivered notifications pages"
        state={state}
        pagination={pagination}
        paginationDisabled={isPending}
        onPageChange={setPage}
      >
        <UndeliveredNotificationsTable notifications={records} />
      </TableResults>
      <ResendAllDialog
        open={confirmingResendAll}
        count={pagination?.total ?? 0}
        onClose={() => setConfirmingResendAll(false)}
      />
    </div>
  );
}

/** The notifications the Conductor gave up delivering: list them, resend one, or resend all. */
export function UndeliveredNotificationsPage(props: AdminPageProps): ReactElement {
  // The gate wraps the query too, so a forbidden operator fires no request at all.
  return (
    <PermissionGate
      requires="notification:read"
      fallback="denied"
      subject="undelivered notifications"
      header={<PageHeader eyebrow={props.eyebrow} title={props.title} />}
    >
      <UndeliveredNotificationsContent {...props} />
    </PermissionGate>
  );
}
