import { useState, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiKeysQueries } from '@/api/api-keys/api-keys-queries';
import type { CreatedApiKey as CreatedApiKeyValue } from '@/api/api-keys/api-keys';
import { sessionQueries } from '@/api/session/session-queries';
import type { AdminPageProps } from '@/lib/admin-page';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Loader } from '@/components/ui/Loader/Loader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { TableResults } from '@/components/ui/TableResults/TableResults';
import { Typography } from '@/components/ui/Typography/Typography';
import { ApiKeysTable } from './components/ApiKeysTable/ApiKeysTable';
import { CreateApiKeyForm } from './components/CreateApiKeyForm/CreateApiKeyForm';
import { CreatedApiKey } from './components/CreatedApiKey/CreatedApiKey';
import { SigningSecret } from './components/SigningSecret/SigningSecret';

function countLabel(count: number): string {
  return `${count} key${count === 1 ? '' : 's'}`;
}

function ApiKeysBody({ organizationId }: { organizationId: string }): ReactElement {
  const {
    data: apiKeys,
    isPending,
    error,
    refetch,
  } = useQuery(apiKeysQueries.list(organizationId));
  // The plain key lives here and nowhere else: not in the query cache, the URL or storage, so
  // dismissing the panel (or leaving the page) is the last time it exists.
  const [created, setCreated] = useState<CreatedApiKeyValue | null>(null);

  if (isPending) {
    return <Loader label="Loading the API keys…" />;
  }

  if (error) {
    return <LoadFailure error={error} subject="the API keys" onRetry={() => refetch()} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto p-8">
      <PermissionGate requires="apiKey:create" fallback="hidden">
        <section aria-labelledby="api-keys-create-heading" className="flex flex-col gap-3">
          <Typography
            variant="caps-tiny"
            as="h2"
            id="api-keys-create-heading"
            className="text-fg-3"
          >
            New key
          </Typography>
          {created ? (
            <CreatedApiKey apiKey={created} onDismiss={() => setCreated(null)} />
          ) : (
            <CreateApiKeyForm organizationId={organizationId} onCreated={setCreated} />
          )}
        </section>
      </PermissionGate>
      <PermissionGate requires="signingSecret:read" fallback="hidden">
        <section aria-labelledby="signing-secret-heading" className="flex flex-col gap-3">
          <Typography variant="caps-tiny" as="h2" id="signing-secret-heading" className="text-fg-3">
            Signing secret
          </Typography>
          <SigningSecret />
        </section>
      </PermissionGate>
      <section aria-labelledby="api-keys-list-heading" className="flex flex-col gap-3">
        <Typography variant="caps-tiny" as="h2" id="api-keys-list-heading" className="text-fg-3">
          Keys
        </Typography>
        <TableResults
          statusMessage={countLabel(apiKeys.length)}
          regionLabel="API keys"
          paginationLabel="API keys pages"
          state={
            apiKeys.length === 0 ? <EmptyState layout="section" title="No API keys" /> : undefined
          }
          pagination={null}
          paginationDisabled={false}
          onPageChange={() => undefined}
        >
          <ApiKeysTable apiKeys={apiKeys} />
        </TableResults>
      </section>
    </div>
  );
}

function ApiKeysContent({ eyebrow, title }: AdminPageProps): ReactElement {
  const { data: session, isPending, error, refetch } = useQuery(sessionQueries.current());

  let body: ReactElement;

  if (isPending) {
    body = <Loader label="Loading the API keys…" />;
  } else if (error) {
    body = <LoadFailure error={error} subject="the API keys" onRetry={() => refetch()} />;
  } else if (!session.organizationId) {
    body = (
      <EmptyState
        title="No active organization"
        body="Ask a platform administrator to add you to one."
      />
    );
  } else {
    body = <ApiKeysBody organizationId={session.organizationId} />;
  }

  return (
    <>
      <PageHeader eyebrow={eyebrow} title={title} />
      {body}
    </>
  );
}

/** The active organization's API keys: create one (its value shown once), list them, revoke. */
export function ApiKeysPage(props: AdminPageProps): ReactElement {
  // The gate wraps the session read too, so a forbidden operator fires no query at all.
  return (
    <PermissionGate
      requires="apiKey:read"
      fallback="denied"
      subject="API keys"
      header={<PageHeader eyebrow={props.eyebrow} title={props.title} />}
    >
      <ApiKeysContent {...props} />
    </PermissionGate>
  );
}
