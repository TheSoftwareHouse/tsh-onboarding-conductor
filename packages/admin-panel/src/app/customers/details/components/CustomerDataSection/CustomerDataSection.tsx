import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CustomerOnboardingData } from '@/api/customers/admin-customer-details';
import { customerQueries } from '@/api/customers/customer-queries';
import { DefinitionList } from '@/components/ui/DefinitionList/DefinitionList';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Loader } from '@/components/ui/Loader/Loader';
import { SectionHeader } from '@/components/ui/SectionHeader/SectionHeader';
import { Typography } from '@/components/ui/Typography/Typography';
import { formatDate } from '@/lib/format-date-time';
import { formatDataValue } from '../../utils/format-data-value';

export interface CustomerDataSectionProps {
  customerId: string;
}

function DroppedRecordNote({ droppedAt }: { droppedAt: string }): ReactElement {
  return (
    <Typography variant="body-sm" className="text-fg-4">
      Collected data was sent on to the client&apos;s system and is not kept here.{' '}
      <span>({formatDate(droppedAt)})</span>
    </Typography>
  );
}

function OnboardingData({ onboarding }: { onboarding: CustomerOnboardingData }): ReactElement {
  const entries = onboarding.fields.map((field) => ({
    key: field.key,
    term: field.label,
    description: (
      <Typography variant="body-sm" as="span" className="text-fg-1">
        {formatDataValue(field.value)}
      </Typography>
    ),
  }));
  const otherEntries =
    onboarding.otherData === null
      ? []
      : Object.entries(onboarding.otherData).map(([key, value]) => ({
          key,
          term: key,
          description: (
            <Typography variant="body-sm" as="span" className="text-fg-1">
              {formatDataValue(value)}
            </Typography>
          ),
        }));

  return (
    <div className="flex flex-col gap-2 px-8 py-5">
      <Typography variant="mono" as="h3" className="text-fg-1">
        {onboarding.workflowKey} v{onboarding.workflowVersion} · {formatDate(onboarding.createdAt)}
      </Typography>
      {onboarding.localRecordDroppedAt !== null && (
        <DroppedRecordNote droppedAt={onboarding.localRecordDroppedAt} />
      )}
      {onboarding.localRecordDroppedAt === null &&
        entries.length === 0 &&
        otherEntries.length === 0 && (
          <Typography variant="body-sm" className="text-fg-4">
            No data collected.
          </Typography>
        )}
      {entries.length > 0 && <DefinitionList entries={entries} />}
      {onboarding.otherData !== null && (
        <>
          <Typography variant="caps-tiny" as="h4" className="mt-3 text-fg-4">
            Other data
          </Typography>
          <DefinitionList entries={otherEntries} termVariant="mono" />
        </>
      )}
    </div>
  );
}

/** The data collected about the customer. Opening it is recorded in the audit log, so it loads once per visit. */
export function CustomerDataSection({ customerId }: CustomerDataSectionProps): ReactElement {
  const { data, error, isPending, refetch } = useQuery(customerQueries.data(customerId));

  return (
    <section>
      <SectionHeader
        title="Collected data"
        meta="Viewing this data is recorded in the audit log."
      />
      {isPending && <Loader label="Loading collected data…" />}
      {error !== null && (
        <LoadFailure
          error={error}
          subject="collected data"
          layout="section"
          onRetry={() => void refetch()}
        />
      )}
      {data?.onboardings.length === 0 && (
        <EmptyState
          layout="section"
          title="No collected data"
          body="This customer has no onboarding to collect data from."
        />
      )}
      {data?.onboardings.map((onboarding) => (
        <OnboardingData key={onboarding.onboardingId} onboarding={onboarding} />
      ))}
    </section>
  );
}
