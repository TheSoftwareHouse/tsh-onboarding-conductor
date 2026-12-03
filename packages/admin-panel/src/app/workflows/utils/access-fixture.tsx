import type { ReactElement, ReactNode } from 'react';
import type { EnginePermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';

export const WORKFLOW_WRITE_PERMISSIONS: EnginePermission[] = [
  'workflow:read',
  'workflow:write',
  'workflow:publish',
];

/** A member holding exactly `permissions`, for specs that render gated controls. */
export function accessWith(permissions: EnginePermission[]): Access {
  return {
    can: (permission) => permissions.includes(permission),
    canInOrganization: () => false,
    isSuperadmin: false,
    organizationRole: 'manager',
    platformRole: null,
  };
}

export function WithAccess({
  permissions = WORKFLOW_WRITE_PERMISSIONS,
  children,
}: {
  permissions?: EnginePermission[];
  children: ReactNode;
}): ReactElement {
  return (
    <AccessContext.Provider value={accessWith(permissions)}>{children}</AccessContext.Provider>
  );
}
