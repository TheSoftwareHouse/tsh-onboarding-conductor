import type { ReactElement } from 'react';
import type { AgreementWorkflow } from '@/api/agreements/agreement-workflows';
import { Table, LinkedRow, RowLink, Td, Th } from '@/components/ui/DataTable/DataTable';
import { ArrowForward } from '@/components/ui/icons';
import { ADMIN_ROUTES } from '@/constants/routes';

export interface AgreementWorkflowsTableProps {
  agreementKey: string;
  records: AgreementWorkflow[];
}

/** `v1, v2` for the revisions that declare the agreement. */
function describeVersions(workflow: AgreementWorkflow): string {
  return workflow.revisions.map((revision) => `v${revision.version}`).join(', ');
}

/** The distinct steps that accept the agreement, comma-joined. */
function describeSteps(workflow: AgreementWorkflow): string | null {
  const steps = new Set<string>();
  for (const revision of workflow.revisions) {
    if (revision.step !== null) {
      steps.add(revision.step);
    }
  }
  return steps.size === 0 ? null : [...steps].join(', ');
}

/** One row per workflow whose revisions declare the agreement. */
export function AgreementWorkflowsTable({
  agreementKey,
  records,
}: AgreementWorkflowsTableProps): ReactElement {
  return (
    <Table caption={`Workflows referencing ${agreementKey}`} className="min-w-190">
      <thead>
        <tr>
          <Th className="w-[40%]">Workflow</Th>
          <Th>Versions referencing it</Th>
          <Th>Accepted at step</Th>
          <Th align="end" />
        </tr>
      </thead>
      <tbody>
        {records.map((record) => {
          const steps = describeSteps(record);
          return (
            <LinkedRow key={record.workflowId}>
              <Td className="max-w-0">
                <div className="flex min-w-0 flex-col gap-0.5 leading-tight">
                  <RowLink
                    to={ADMIN_ROUTES.workflows.details(record.workflowId)}
                    className="truncate font-mono text-mono text-fg-1"
                  >
                    {record.workflowId}
                  </RowLink>
                  {record.name !== null && (
                    <span className="truncate text-body-sm text-fg-3">{record.name}</span>
                  )}
                </div>
              </Td>
              <Td variant="nowrap">
                <span className="font-mono text-mono text-fg-2">{describeVersions(record)}</span>
                {record.revisions.some((revision) => revision.status === 'draft') && (
                  <span className="ml-1 text-caps-tiny text-fg-4 uppercase">draft</span>
                )}
              </Td>
              <Td variant="mono">{steps ?? <span className="text-tsh-gray-400">—</span>}</Td>
              <Td variant="end">
                <span className="inline-flex">
                  <ArrowForward aria-hidden className="size-4.5 text-tsh-gray-400" />
                </span>
              </Td>
            </LinkedRow>
          );
        })}
      </tbody>
    </Table>
  );
}
