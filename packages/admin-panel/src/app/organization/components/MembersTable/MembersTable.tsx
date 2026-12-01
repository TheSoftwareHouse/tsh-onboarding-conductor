import type { ReactElement } from 'react';
import { useMutation } from '@tanstack/react-query';
import { organizationMutations } from '@/api/organization/organization-mutations';
import {
  ORGANIZATION_ROLES,
  type OrganizationMember,
  type OrganizationRole,
} from '@/api/organization/organization';
import { Button } from '@/components/ui/Button/Button';
import { Table, Td, Th } from '@/components/ui/DataTable/DataTable';
import { Select } from '@/components/ui/Select/Select';
import { ORGANIZATION_ROLE_LABELS, PLATFORM_ROLE_LABELS, toRoleItems } from '@/lib/role-labels';
import { useAccess } from '@/lib/use-access';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';

export interface MembersTableProps {
  members: readonly OrganizationMember[];
}

const ROLE_ITEMS = toRoleItems(ORGANIZATION_ROLES, ORGANIZATION_ROLE_LABELS);

/** The organization's members, each with a role picker and a remove action. A super admin's row follows the platform role and offers neither; the engine judges the rest. */
export function MembersTable({ members }: MembersTableProps): ReactElement {
  const updateRole = useMutation(organizationMutations.updateRole());
  const removeMember = useMutation(organizationMutations.removeMember());
  const { canInOrganization } = useAccess();
  const canChangeRole = canInOrganization('member:update');
  const canRemove = canInOrganization('member:delete');
  const isBusy = updateRole.isPending || removeMember.isPending;

  const handleRoleChange = (member: OrganizationMember, role: OrganizationRole): void => {
    if (role === member.role) return;
    updateRole.mutate(
      { memberId: member.id, role },
      {
        onSuccess: () =>
          showSuccessToast(`${member.user.email} is now ${ORGANIZATION_ROLE_LABELS[role]}`),
        onError: (error) => showErrorToast('Role not changed', error.message),
      },
    );
  };

  const handleRemove = (member: OrganizationMember): void => {
    removeMember.mutate(member.id, {
      onSuccess: () => showSuccessToast(`${member.user.email} removed`),
      onError: (error) => showErrorToast('Member not removed', error.message),
    });
  };

  return (
    <Table caption="Organization members">
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Email</Th>
          <Th>Role</Th>
          {canRemove ? (
            <Th align="end">
              <span className="sr-only">Actions</span>
            </Th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {members.map((member) => (
          <tr key={member.id}>
            <Td>{member.user.name}</Td>
            <Td variant="mono">{member.user.email}</Td>
            <Td>
              {member.superadminGrant ? (
                PLATFORM_ROLE_LABELS.superadmin
              ) : canChangeRole ? (
                <Select
                  aria-label={`Role of ${member.user.email}`}
                  items={ROLE_ITEMS}
                  value={member.role as OrganizationRole}
                  onValueChange={(role) => handleRoleChange(member, role)}
                  disabled={isBusy}
                />
              ) : (
                ORGANIZATION_ROLE_LABELS[member.role as OrganizationRole]
              )}
            </Td>
            {canRemove ? (
              <Td variant="end">
                {member.superadminGrant ? null : (
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label={`Remove ${member.user.email}`}
                    disabled={isBusy}
                    onClick={() => handleRemove(member)}
                  >
                    Remove
                  </Button>
                )}
              </Td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
