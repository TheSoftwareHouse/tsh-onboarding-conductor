import type { ReactElement } from 'react';
import { useMutation } from '@tanstack/react-query';
import { organizationMutations } from '@/api/organization/organization-mutations';
import type { OrganizationInvitation, OrganizationRole } from '@/api/organization/organization';
import { Button } from '@/components/ui/Button/Button';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { ORGANIZATION_ROLE_LABELS } from '@/lib/role-labels';
import { useAccess } from '@/lib/use-access';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';

export interface InvitationsTableProps {
  /** Pending invitations only. */
  invitations: readonly OrganizationInvitation[];
}

/** Invitations still waiting for an answer, each with a cancel action. */
export function InvitationsTable({ invitations }: InvitationsTableProps): ReactElement {
  const canCancel = useAccess().canInOrganization('invitation:cancel');
  const cancel = useMutation(organizationMutations.cancelInvitation());

  const handleCancel = (invitation: OrganizationInvitation): void => {
    cancel.mutate(invitation.id, {
      onSuccess: () => showSuccessToast(`Invitation for ${invitation.email} cancelled`),
      onError: (error) => showErrorToast('Invitation not cancelled', error.message),
    });
  };

  return (
    <Table caption="Pending invitations">
      <thead>
        <tr>
          <Th>Email</Th>
          <Th>Role</Th>
          <Th>Expires</Th>
          {canCancel ? (
            <Th align="end">
              <span className="sr-only">Actions</span>
            </Th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {invitations.map((invitation) => (
          <tr key={invitation.id}>
            <Td variant="mono">{invitation.email}</Td>
            <Td>{ORGANIZATION_ROLE_LABELS[invitation.role as OrganizationRole]}</Td>
            <Td variant="nowrap">{new Date(invitation.expiresAt).toLocaleDateString()}</Td>
            {canCancel ? (
              <Td variant="end">
                <Button
                  variant="danger"
                  size="sm"
                  aria-label={`Cancel invitation for ${invitation.email}`}
                  disabled={cancel.isPending}
                  onClick={() => handleCancel(invitation)}
                >
                  Cancel
                </Button>
              </Td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
