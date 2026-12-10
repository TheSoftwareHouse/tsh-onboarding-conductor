import { useState, type ReactElement } from 'react';
import type { ApiKeySummary } from '@/api/api-keys/api-keys';
import { Button } from '@/components/ui/Button/Button';
import { Chip } from '@/components/ui/Chip/Chip';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { useAccess } from '@/lib/use-access';
import { RevokeApiKeyDialog } from '../RevokeApiKeyDialog/RevokeApiKeyDialog';

export interface ApiKeysTableProps {
  apiKeys: readonly ApiKeySummary[];
}

/** The organization's keys: label, the non-secret start and creation date, each with a revoke action. */
export function ApiKeysTable({ apiKeys }: ApiKeysTableProps): ReactElement {
  const canRevoke = useAccess().canInOrganization('apiKey:delete');
  const [revoking, setRevoking] = useState<ApiKeySummary | null>(null);

  return (
    <>
      <Table caption="API keys">
        <thead>
          <tr>
            <Th>Label</Th>
            <Th>Start</Th>
            <Th>Created</Th>
            {canRevoke ? (
              <Th align="end">
                <span className="sr-only">Actions</span>
              </Th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {apiKeys.map((apiKey) => (
            <tr key={apiKey.id}>
              <Td>
                <span className="inline-flex items-center gap-2">
                  {apiKey.name ?? 'Unnamed key'}
                  {apiKey.enabled ? null : (
                    <Chip tone="muted" size="status">
                      Disabled
                    </Chip>
                  )}
                </span>
              </Td>
              <Td variant="mono">{apiKey.start ? `${apiKey.start}…` : ''}</Td>
              <Td variant="nowrap">{apiKey.createdAt.toLocaleDateString()}</Td>
              {canRevoke ? (
                <Td variant="end">
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label={`Revoke ${apiKey.name ?? 'unnamed key'}`}
                    onClick={() => setRevoking(apiKey)}
                  >
                    Revoke
                  </Button>
                </Td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </Table>
      <RevokeApiKeyDialog apiKey={revoking} onClose={() => setRevoking(null)} />
    </>
  );
}
