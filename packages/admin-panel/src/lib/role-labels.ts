import type { OrganizationRole } from '@/api/organization/organization';
import type { PlatformRole } from '@/api/platform/platform';

export const ORGANIZATION_ROLE_LABELS: Record<OrganizationRole, string> = {
  admin: 'Admin',
  manager: 'Manager',
};

export const PLATFORM_ROLE_LABELS: Record<PlatformRole, string> = {
  user: 'User',
  superadmin: 'Super admin',
};

/** The label of a role-picker option set, values unchanged. */
export function toRoleItems<Role extends string>(
  roles: readonly Role[],
  labels: Record<Role, string>,
): { value: Role; label: string }[] {
  return roles.map((role) => ({ value: role, label: labels[role] }));
}
