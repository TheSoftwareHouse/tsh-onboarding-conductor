import type { ReactElement, ReactNode } from 'react';
import type { AgreementFamily } from '@/api/agreements/agreement-families';
import { TableResults } from '@/components/ui/TableResults/TableResults';
import type { PaginationWindow } from '@/lib/pagination';
import { AgreementTable } from './AgreementTable';

export interface AgreementResultsProps {
  /** Null hides the footer. */
  statusMessage: string | null;
  /** Replaces the rows and the footer. */
  state?: ReactNode;
  visibleRecords: AgreementFamily[];
  /** Null while no page window is available, which also hides the pager. */
  pagination: PaginationWindow | null;
  paginationDisabled: boolean;
  onPageChange: (page: number) => void;
}

/** Thin wrapper binding the shared results band to the agreements table. */
export function AgreementResults({
  statusMessage,
  state,
  visibleRecords,
  pagination,
  paginationDisabled,
  onPageChange,
}: AgreementResultsProps): ReactElement {
  return (
    <TableResults
      statusMessage={statusMessage}
      regionLabel="Agreements results"
      paginationLabel="Agreement pages"
      state={state}
      pagination={pagination}
      paginationDisabled={paginationDisabled}
      onPageChange={onPageChange}
    >
      <AgreementTable records={visibleRecords} />
    </TableResults>
  );
}
