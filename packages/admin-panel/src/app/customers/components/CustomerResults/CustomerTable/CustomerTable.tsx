import type { ReactElement } from 'react';
import type { AdminCustomer } from '@/api/customers/admin-customers';
import { Table, Th } from '@/components/ui/DataTable/DataTable';
import { CustomerTableRow } from './CustomerTableRow/CustomerTableRow';

export interface CustomerTableProps {
  records: AdminCustomer[];
}

/** Renders the semantic results table: caption, column headers and data rows. */
export function CustomerTable({ records }: CustomerTableProps): ReactElement {
  return (
    <Table caption="Customers matching the current filters">
      <thead>
        <tr>
          <Th>Customer ID</Th>
          <Th>External ID</Th>
          <Th>Created</Th>
          <Th>Latest onboarding</Th>
        </tr>
      </thead>
      <tbody>
        {records.map((record) => (
          <CustomerTableRow key={record.id} record={record} />
        ))}
      </tbody>
    </Table>
  );
}
