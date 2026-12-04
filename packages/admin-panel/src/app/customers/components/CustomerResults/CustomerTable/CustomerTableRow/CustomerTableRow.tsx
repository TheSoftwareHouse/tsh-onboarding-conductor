import type { ReactElement } from 'react';
import type { AdminCustomer } from '@/api/customers/admin-customers';
import { Td } from '@/components/ui/DataTable/DataTable';
import { OnboardingStatusChip } from '@/components/ui/OnboardingStatusChip/OnboardingStatusChip';
import { formatDate } from '@/lib/format-date-time';

export interface CustomerTableRowProps {
  record: AdminCustomer;
}

/** One row across the agreed columns; a customer has no details page, so nothing links. */
export function CustomerTableRow({ record }: CustomerTableRowProps): ReactElement {
  return (
    <tr>
      <Td variant="mono" className="text-fg-1">
        {record.id}
      </Td>
      <Td variant="mono">
        {record.externalId === null ? (
          <span className="font-sans text-body-sm text-tsh-gray-400">Not set</span>
        ) : (
          record.externalId
        )}
      </Td>
      <Td variant="nowrap">{formatDate(record.createdAt)}</Td>
      <Td>
        {record.latestOnboarding === null ? (
          <span className="text-body-sm text-tsh-gray-400">No onboarding</span>
        ) : (
          <OnboardingStatusChip status={record.latestOnboarding.status} />
        )}
      </Td>
    </tr>
  );
}
