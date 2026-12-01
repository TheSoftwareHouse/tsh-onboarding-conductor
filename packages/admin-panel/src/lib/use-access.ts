import { createContext, useContext } from 'react';
import {
  ORGANIZATION_PERMISSIONS,
  type EnginePermission,
  type OrganizationPermission,
} from '@/api/session/session';
import type { OrganizationRole } from '@/api/organization/organization';

/** What a page, section or action needs: an engine statement, an organization one, or the platform role. */
export type AccessRequirement = EnginePermission | OrganizationPermission | 'superadmin';

/** The signed-in operator's access. Cosmetic: the engine's own check is what enforces it. */
export interface Access {
  /** Engine statements: a superadmin passes, like the engine's guard. */
  can: (permission: EnginePermission) => boolean;
  /** Organization statements: no superadmin short-circuit, as better-auth enforces the role held. */
  canInOrganization: (permission: OrganizationPermission) => boolean;
  isSuperadmin: boolean;
  organizationRole: OrganizationRole | null;
  platformRole: string | null;
}

export const AccessContext = createContext<Access | null>(null);

/** The operator's access; defined everywhere below `AuthGate`, so it has no loading state. */
export function useAccess(): Access {
  const access = useContext(AccessContext);

  if (!access) {
    throw new Error('useAccess must be used inside AccessProvider.');
  }

  return access;
}

function isOrganizationPermission(
  requirement: AccessRequirement,
): requirement is OrganizationPermission {
  return (ORGANIZATION_PERMISSIONS as readonly string[]).includes(requirement);
}

/** Whether the access meets a requirement; no requirement always passes. */
export function meetsRequirement(access: Access, requirement?: AccessRequirement): boolean {
  if (requirement === undefined) {
    return true;
  }

  if (requirement === 'superadmin') {
    return access.isSuperadmin;
  }

  return isOrganizationPermission(requirement)
    ? access.canInOrganization(requirement)
    : access.can(requirement);
}
