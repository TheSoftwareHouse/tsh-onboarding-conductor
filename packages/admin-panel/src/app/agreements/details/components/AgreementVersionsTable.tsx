import type { ReactElement } from 'react';
import type { AgreementVersion } from '@/api/agreements/agreement-versions';
import { Chip } from '@/components/ui/Chip/Chip';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { formatDateTime } from '@/lib/format-date-time';

export interface AgreementVersionsTableProps {
  agreementKey: string;
  records: AgreementVersion[];
}

/** One row per published version; the current one is filled, older ones outlined. */
export function AgreementVersionsTable({
  agreementKey,
  records,
}: AgreementVersionsTableProps): ReactElement {
  return (
    <Table caption={`Published versions of ${agreementKey}`} className="min-w-190">
      <thead>
        <tr>
          <Th>Version</Th>
          <Th>Status</Th>
          <Th>Published</Th>
          <Th>Version ID</Th>
        </tr>
      </thead>
      <tbody>
        {records.map((record) => (
          <tr key={record.id}>
            <Td>
              <span className="font-mono text-mono text-fg-1">v{record.version}</span>
            </Td>
            <Td>
              <Chip tone={record.current ? 'strong' : 'muted'} size="status">
                {record.current ? 'Current' : 'Superseded'}
              </Chip>
            </Td>
            <Td variant="nowrap">{formatDateTime(record.publishedAt)}</Td>
            <Td variant="mono">{record.id}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
