import type { ReactElement } from 'react';
import { useLocation } from 'react-router';
import type { AdminCustomer } from '@/api/customers/admin-customers';
import { LinkedRow, RowLink, Td } from '@/components/ui/DataTable/DataTable';
import { OnboardingStatusChip } from '@/components/ui/OnboardingStatusChip/OnboardingStatusChip';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDate } from '@/lib/format-date-time';

export interface CustomerTableRowProps {
  record: AdminCustomer;
}

/** One row across the agreed columns; the identifier's link covers the whole row. */
export function CustomerTableRow({ record }: CustomerTableRowProps): ReactElement {
  // Carries the list's search string so Back restores the filtered list.
  const { search } = useLocation();

  return (
    <LinkedRow>
      <Td variant="mono" className="text-fg-1">
        <RowLink to={{ pathname: ADMIN_ROUTES.customers.details(record.id), search }}>
          {record.id}
        </RowLink>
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
    </LinkedRow>
  );
}
