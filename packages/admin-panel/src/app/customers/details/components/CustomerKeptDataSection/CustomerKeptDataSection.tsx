import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { customerQueries } from '@/api/customers/customer-queries';
import { DefinitionList } from '@/components/ui/DefinitionList/DefinitionList';
import { SectionHeader } from '@/components/ui/SectionHeader/SectionHeader';
import { Typography } from '@/components/ui/Typography/Typography';
import { formatDate } from '@/lib/format-date-time';
import { formatDataValue } from '../../utils/format-data-value';

export interface CustomerKeptDataSectionProps {
  customerId: string;
}

/**
 * The data the Conductor keeps on the customer. It reads the query `CustomerDataSection` already
 * runs, so it costs no second (audited) request, and it stays hidden until there is data to show:
 * the loading and error states belong to `CustomerDataSection`.
 */
export function CustomerKeptDataSection({
  customerId,
}: CustomerKeptDataSectionProps): ReactElement | null {
  const { data } = useQuery(customerQueries.data(customerId));
  const keptData = data?.keptData ?? null;

  if (keptData === null) {
    return null;
  }

  const entries = keptData.fields.map((field) => ({
    key: field.key,
    term: field.label,
    description: (
      <Typography variant="body-sm" as="span" className="text-fg-1">
        {formatDataValue(field.value)}
      </Typography>
    ),
  }));

  return (
    <section>
      <SectionHeader title="Kept data" meta={`Last updated ${formatDate(keptData.updatedAt)}`} />
      <div className="px-8 py-5">
        <DefinitionList entries={entries} />
      </div>
    </section>
  );
}
