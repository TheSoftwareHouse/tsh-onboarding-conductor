import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { customerQueries } from '@/api/customers/customer-queries';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Loader } from '@/components/ui/Loader/Loader';
import { SectionHeader } from '@/components/ui/SectionHeader/SectionHeader';
import { TextLink } from '@/components/ui/TextLink/TextLink';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDateTime } from '@/lib/format-date-time';

export interface CustomerAgreementsSectionProps {
  customerId: string;
}

/** One row per agreement version the customer accepted, with the date of that acceptance. */
export function CustomerAgreementsSection({
  customerId,
}: CustomerAgreementsSectionProps): ReactElement {
  const { data, error, isPending, refetch } = useQuery(customerQueries.agreements(customerId));

  return (
    <section>
      <SectionHeader title="Agreements" />
      {isPending && <Loader label="Loading agreements…" />}
      {error !== null && (
        <LoadFailure
          error={error}
          subject="agreements"
          layout="section"
          onRetry={() => void refetch()}
        />
      )}
      {data?.length === 0 && (
        <EmptyState
          layout="section"
          title="No agreements accepted"
          body="This customer has not accepted any agreement."
        />
      )}
      {data !== undefined && data.length > 0 && (
        <Table caption="Agreements accepted by this customer">
          <thead>
            <tr>
              <Th>Agreement</Th>
              <Th>Type</Th>
              <Th>Version</Th>
              <Th>Accepted</Th>
              <Th>Onboarding</Th>
            </tr>
          </thead>
          <tbody>
            {data.map((agreement) => (
              <tr key={`${agreement.onboardingId}:${agreement.key}:${agreement.version}`}>
                <Td variant="mono" className="text-fg-1">
                  {agreement.key}
                </Td>
                <Td variant="mono">{agreement.type}</Td>
                <Td variant="mono">v{agreement.version}</Td>
                <Td variant="nowrap">{formatDateTime(agreement.acceptedAt)}</Td>
                <Td variant="mono">
                  <TextLink
                    variant="mono"
                    to={ADMIN_ROUTES.onboardings.details(agreement.onboardingId)}
                  >
                    {agreement.onboardingId}
                  </TextLink>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
