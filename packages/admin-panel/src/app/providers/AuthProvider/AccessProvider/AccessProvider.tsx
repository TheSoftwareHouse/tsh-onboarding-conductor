import type { ReactElement, ReactNode } from 'react';
import { useMemo } from 'react';
import { isSuperadmin } from '@/api/platform/platform';
import type { AdminSession } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { authClient } from '@/services/auth/auth-client';
import { isAuthEnabled } from '@/services/auth/auth-config';

const AUTH_OFF_ACCESS: Access = {
  can: () => true,
  canInOrganization: () => false,
  isSuperadmin: false,
  organizationRole: null,
  platformRole: null,
};

export interface AccessProviderProps {
  /** What `GET /v1/admin/session` answered; unused while sign-in is switched off. */
  access?: AdminSession;
  children: ReactNode;
}

function SignedInAccessProvider({ access, children }: AccessProviderProps): ReactElement {
  const { data: session } = authClient.useSession();
  const isPlatformAdmin = session ? isSuperadmin(session.user) : false;
  const permissions = access?.permissions;
  const organizationRole = access?.organizationRole ?? null;
  const platformRole = access?.platformRole ?? null;

  const value = useMemo<Access>(() => {
    const held = new Set(permissions);

    return {
      can: (permission) => isPlatformAdmin || held.has(permission),
      canInOrganization: (permission) => held.has(permission),
      isSuperadmin: isPlatformAdmin,
      organizationRole,
      platformRole,
    };
  }, [permissions, isPlatformAdmin, organizationRole, platformRole]);

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

/** Provides `useAccess()`. With sign-in off it allows every engine statement but no organization or superadmin one, as better-auth is not mounted. */
export function AccessProvider({ access, children }: AccessProviderProps): ReactElement {
  if (!isAuthEnabled()) {
    return <AccessContext.Provider value={AUTH_OFF_ACCESS}>{children}</AccessContext.Provider>;
  }

  return <SignedInAccessProvider access={access}>{children}</SignedInAccessProvider>;
}
