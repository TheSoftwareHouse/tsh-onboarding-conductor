import type { ReactElement } from 'react';
import { useLocation } from 'react-router';
import type { AgreementFamily } from '@/api/agreements/agreement-families';
import { Chip } from '@/components/ui/Chip/Chip';
import { LinkedRow, RowLink, Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { ArrowForward } from '@/components/ui/icons';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDateTime } from '@/lib/format-date-time';
import { AGREEMENT_TYPE_LABELS } from '../../constants/agreement-types';

export interface AgreementTableProps {
  records: AgreementFamily[];
}

/** `6 workflows` / `1 workflow`, with the unit in a quieter tone. */
function describeUsage(count: number): ReactElement {
  if (count === 0) {
    return <span className="text-body-sm text-tsh-gray-400">Not used</span>;
  }

  return (
    <span className="inline-flex items-baseline gap-1">
      <span className="font-mono text-mono text-fg-2">{count}</span>
      <span className="text-body-sm text-fg-3">{count === 1 ? 'workflow' : 'workflows'}</span>
    </span>
  );
}

/** Renders the semantic results table: caption, column headers and data rows. */
export function AgreementTable({ records }: AgreementTableProps): ReactElement {
  // Carries the list's search string so Back restores the filtered list.
  const { search } = useLocation();

  return (
    <Table caption="Agreement families matching the current filters">
      <thead>
        <tr>
          <Th className="w-[30%]">Agreement</Th>
          <Th>Type</Th>
          <Th>Current</Th>
          <Th>Versions</Th>
          <Th>Used by</Th>
          <Th>Last published</Th>
          <Th align="end" />
        </tr>
      </thead>
      <tbody>
        {records.map((record) => (
          <LinkedRow key={record.key}>
            <Td className="w-[30%] max-w-0">
              <RowLink
                to={{ pathname: ADMIN_ROUTES.agreements.details(record.key), search }}
                className="truncate font-mono text-mono text-fg-1"
              >
                {record.key}
              </RowLink>
            </Td>
            <Td>
              <Chip tone="neutral">{AGREEMENT_TYPE_LABELS[record.type]}</Chip>
            </Td>
            <Td variant="nowrap">
              {record.currentVersion === null ? (
                <span className="text-tsh-gray-400">—</span>
              ) : (
                <span className="font-mono text-mono text-fg-1">v{record.currentVersion}</span>
              )}
            </Td>
            <Td variant="nowrap">
              <span className="font-mono text-mono text-fg-2">{record.versionCount}</span>
            </Td>
            <Td variant="nowrap">{describeUsage(record.usedByCount)}</Td>
            <Td variant="nowrap" className="text-fg-3">
              {record.lastPublishedAt === null ? '—' : formatDateTime(record.lastPublishedAt)}
            </Td>
            <Td variant="end">
              <span className="inline-flex">
                <ArrowForward aria-hidden className="size-4.5 text-tsh-gray-400" />
              </span>
            </Td>
          </LinkedRow>
        ))}
      </tbody>
    </Table>
  );
}
