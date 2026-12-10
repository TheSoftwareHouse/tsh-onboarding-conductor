import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { customerQueries } from '@/api/customers/customer-queries';
import { LinkedRow, RowLink, Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Loader } from '@/components/ui/Loader/Loader';
import { OnboardingStatusChip } from '@/components/ui/OnboardingStatusChip/OnboardingStatusChip';
import { SectionHeader } from '@/components/ui/SectionHeader/SectionHeader';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDateTime, formatNullableDateTime } from '@/lib/format-date-time';

export interface CustomerOnboardingsSectionProps {
  customerId: string;
}

/** Every onboarding run of the customer; each row opens that onboarding's details page. */
export function CustomerOnboardingsSection({
  customerId,
}: CustomerOnboardingsSectionProps): ReactElement {
  const { data, error, isPending, refetch } = useQuery(customerQueries.onboardings(customerId));

  return (
    <section>
      <SectionHeader
        title="Onboardings"
        meta={data === undefined ? undefined : `${data.length} in total`}
      />
      {isPending && <Loader label="Loading onboardings…" />}
      {error !== null && (
        <LoadFailure
          error={error}
          subject="onboardings"
          layout="section"
          onRetry={() => void refetch()}
        />
      )}
      {data?.length === 0 && (
        <EmptyState
          layout="section"
          title="No onboardings"
          body="This customer has not been onboarded yet."
        />
      )}
      {data !== undefined && data.length > 0 && (
        <Table caption="Onboardings of this customer">
          <thead>
            <tr>
              <Th>Workflow</Th>
              <Th>Version</Th>
              <Th>Status</Th>
              <Th>Started</Th>
              <Th>Completed</Th>
            </tr>
          </thead>
          <tbody>
            {data.map((onboarding) => (
              <LinkedRow key={onboarding.id}>
                <Td variant="mono" className="text-fg-1">
                  <RowLink to={ADMIN_ROUTES.onboardings.details(onboarding.id)}>
                    {onboarding.workflowKey}
                  </RowLink>
                </Td>
                <Td variant="mono">v{onboarding.workflowVersion}</Td>
                <Td>
                  <OnboardingStatusChip status={onboarding.status} />
                </Td>
                <Td variant="nowrap">{formatDateTime(onboarding.createdAt)}</Td>
                <Td variant="nowrap">{formatNullableDateTime(onboarding.completedAt)}</Td>
              </LinkedRow>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
