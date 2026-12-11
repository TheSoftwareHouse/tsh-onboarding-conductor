import type { ReactElement, ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router';
import { agreementQueries } from '@/api/agreements/agreement-queries';
import type { AgreementVersion } from '@/api/agreements/agreement-versions';
import { Button } from '@/components/ui/Button/Button';
import { Chip } from '@/components/ui/Chip/Chip';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Loader } from '@/components/ui/Loader/Loader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { TableResults } from '@/components/ui/TableResults/TableResults';
import { Typography } from '@/components/ui/Typography/Typography';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDateTime } from '@/lib/format-date-time';
import { DEFAULT_PAGE, describeRange } from '@/lib/pagination';
import { useAccess } from '@/lib/use-access';
import { AGREEMENT_TYPE_LABELS } from '../constants/agreement-types';
import { PublishAgreementDialog } from '../components/PublishAgreementDialog/PublishAgreementDialog';
import { AgreementTabs } from './components/AgreementTabs';
import { AgreementVersionsTable } from './components/AgreementVersionsTable';
import { AgreementWorkflowsTable } from './components/AgreementWorkflowsTable';
import { useAgreementDetailsSearchParams } from './hooks/useAgreementDetailsSearchParams';
import { AGREEMENTS_PAGE_SIZE } from '../utils/filter-agreements';
import { stripAgreementDetailsParams } from './utils/agreement-details-search-params';

function MetaItem({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <Typography variant="caps-tiny" as="span" className="text-fg-4">
        {label}
      </Typography>
      {children}
    </div>
  );
}

/** `/agreements/:agreementKey`: one agreement family's versions and the workflows that require it. */
export function AgreementDetailsPage(): ReactElement {
  const { agreementKey = '' } = useParams();
  const params = useAgreementDetailsSearchParams();
  // The Workflows tab lists workflow data, so the engine also requires workflow:read for it.
  const canReadWorkflows = useAccess().can('workflow:read');
  const view = canReadWorkflows ? params.view : 'versions';
  const { search } = useLocation();
  const backTo = {
    pathname: ADMIN_ROUTES.agreements.root,
    search: stripAgreementDetailsParams(search),
  };

  // The first page carries the header's facts: newest first, so it holds the current version and the last publish.
  const head = useQuery(
    agreementQueries.versions(agreementKey, DEFAULT_PAGE, AGREEMENTS_PAGE_SIZE),
  );
  const versions = useQuery({
    ...agreementQueries.versions(agreementKey, params.versionsPage, AGREEMENTS_PAGE_SIZE),
    enabled: head.isSuccess,
  });
  // The reference scan reads every workflow revision, so it waits for the Workflows tab; its count shows from then on.
  const workflows = useQuery({
    ...agreementQueries.workflows(agreementKey, params.workflowsPage, AGREEMENTS_PAGE_SIZE),
    enabled: head.isSuccess && view === 'workflows',
  });

  const newest: AgreementVersion | undefined = head.data?.records[0];
  const current = head.data?.records.find((record) => record.current);

  const header = (
    <header className="flex flex-none flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b border-border-rule px-8 py-5">
      <div className="flex min-w-72 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-2 **:leading-natural">
          <Typography
            as={Link}
            to={backTo}
            variant="caps-tiny"
            className="text-fg-4 no-underline hover:underline"
          >
            Agreements
          </Typography>
          <Typography variant="caps-tiny" as="span" className="text-fg-4">
            /
          </Typography>
          <Typography variant="caps-tiny" as="span" className="text-tsh-black">
            {agreementKey}
          </Typography>
        </div>
        <div className="flex min-w-0 items-center gap-4">
          <Typography variant="h5" as="h1" className="min-w-0 truncate text-tsh-black">
            {agreementKey}
          </Typography>
          {current !== undefined && (
            <Chip tone="strong" size="status" className="shrink-0 leading-natural">
              v{current.version} current
            </Chip>
          )}
        </div>
      </div>
      {newest !== undefined && current !== undefined && (
        <PermissionGate requires="agreement:write" fallback="hidden">
          <div className="flex flex-none flex-wrap items-center gap-2">
            <PublishAgreementDialog
              mode="newVersion"
              agreementKey={agreementKey}
              type={newest.type}
              currentVersion={current.version}
            />
          </div>
        </PermissionGate>
      )}
    </header>
  );

  const backAction = (
    <Button as={Link} to={backTo} variant="primary" size="lg">
      Back to agreements
    </Button>
  );
  const notFoundBody = `No agreement has the key ${agreementKey}.`;

  if (head.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <Loader label="Loading agreement…" />
      </div>
    );
  }

  if (head.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <LoadFailure
          error={head.error}
          subject="agreement"
          onRetry={() => void head.refetch()}
          notFound={{
            title: 'Agreement not found',
            body: notFoundBody,
            actions: backAction,
          }}
        />
      </div>
    );
  }

  const versionsWindow = versions.data?.pagination ?? null;
  const workflowsWindow = workflows.data?.pagination ?? null;

  let versionsState: ReactNode;
  if (versions.isPending) {
    versionsState = <Loader label="Loading versions…" />;
  } else if (versions.isError) {
    versionsState = (
      <LoadFailure
        error={versions.error}
        subject="versions"
        layout="section"
        onRetry={() => void versions.refetch()}
      />
    );
  } else if (versions.data.records.length === 0) {
    versionsState = <EmptyState kind="noMatch" title="No versions on this page" />;
  }

  let workflowsState: ReactNode;
  if (workflows.isPending) {
    workflowsState = <Loader label="Loading workflows…" />;
  } else if (workflows.isError) {
    workflowsState = (
      <LoadFailure
        error={workflows.error}
        subject="workflows"
        layout="section"
        onRetry={() => void workflows.refetch()}
      />
    );
  } else if (workflows.data.pagination.total === 0) {
    workflowsState = <EmptyState title={`No workflow requires ${agreementKey} yet.`} />;
  } else if (workflows.data.records.length === 0) {
    workflowsState = <EmptyState kind="noMatch" title="No workflows on this page" />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div className="flex flex-none flex-wrap items-center gap-x-5 gap-y-2.5 border-b border-border-hair bg-bg-subtle px-8 py-2.5">
        <MetaItem label="Type">
          <Typography variant="body-sm" as="span" className="text-tsh-black">
            {newest === undefined ? '—' : AGREEMENT_TYPE_LABELS[newest.type]}
          </Typography>
        </MetaItem>
        <span aria-hidden className="w-px self-stretch bg-border-hair" />
        <MetaItem label="Last published">
          <span className="font-mono text-mono whitespace-nowrap text-tsh-black">
            {newest === undefined ? '—' : formatDateTime(newest.publishedAt)}
          </span>
        </MetaItem>
      </div>
      <AgreementTabs
        value={view}
        onValueChange={params.setView}
        versionsCount={head.data.pagination.total}
        workflowsCount={workflowsWindow?.total ?? null}
        versions={
          <TableResults
            statusMessage={
              versionsState === undefined && versionsWindow !== null
                ? describeRange(versionsWindow, 'versions')
                : null
            }
            regionLabel="Versions results"
            paginationLabel="Versions pages"
            state={versionsState}
            pagination={versionsWindow}
            paginationDisabled={versions.isFetching}
            onPageChange={params.setVersionsPage}
          >
            <AgreementVersionsTable
              agreementKey={agreementKey}
              records={versions.data?.records ?? []}
            />
          </TableResults>
        }
        workflows={
          canReadWorkflows && (
            <TableResults
              statusMessage={
                workflowsState === undefined && workflowsWindow !== null
                  ? describeRange(workflowsWindow, 'workflows')
                  : null
              }
              regionLabel="Workflows results"
              paginationLabel="Workflows pages"
              state={workflowsState}
              pagination={workflowsWindow}
              paginationDisabled={workflows.isFetching}
              onPageChange={params.setWorkflowsPage}
            >
              <AgreementWorkflowsTable
                agreementKey={agreementKey}
                records={workflows.data?.records ?? []}
              />
            </TableResults>
          )
        }
      />
    </div>
  );
}
