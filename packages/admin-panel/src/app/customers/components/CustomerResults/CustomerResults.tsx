import type { ReactElement, ReactNode } from 'react';
import type { AdminCustomer } from '@/api/customers/admin-customers';
import { TableResults } from '@/components/ui/TableResults/TableResults';
import type { PaginationWindow } from '@/lib/pagination';
import { CustomerTable } from './CustomerTable/CustomerTable';

export interface CustomerResultsProps {
  /** Null hides the footer. */
  statusMessage: string | null;
  /** Replaces the rows and the footer. */
  state?: ReactNode;
  visibleRecords: AdminCustomer[];
  /** Null while no page window is available, which also hides the pager. */
  pagination: PaginationWindow | null;
  paginationDisabled: boolean;
  onPageChange: (page: number) => void;
}

/** Thin wrapper binding the shared results band to the customers table. */
export function CustomerResults({
  statusMessage,
  state,
  visibleRecords,
  pagination,
  paginationDisabled,
  onPageChange,
}: CustomerResultsProps): ReactElement {
  return (
    <TableResults
      statusMessage={statusMessage}
      regionLabel="Customers results"
      paginationLabel="Customer pages"
      state={state}
      pagination={pagination}
      paginationDisabled={paginationDisabled}
      onPageChange={onPageChange}
    >
      <CustomerTable records={visibleRecords} />
    </TableResults>
  );
}
