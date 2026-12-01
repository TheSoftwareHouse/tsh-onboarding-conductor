import type { ReactElement } from 'react';
import { Button } from '@/components/ui/Button/Button';
import { Logout } from '@/components/ui/icons';
import { Typography } from '@/components/ui/Typography/Typography';
import { SUPERADMIN_ROLE } from '@/api/platform/platform';
import { ORGANIZATION_ROLE_LABELS, PLATFORM_ROLE_LABELS } from '@/lib/role-labels';
import { useAccess, type Access } from '@/lib/use-access';
import { OrganizationSwitcher } from './OrganizationSwitcher/OrganizationSwitcher';
import { authClient } from '@/services/auth/auth-client';
import { isAuthEnabled } from '@/services/auth/auth-config';

/** First letter of the first two words, so "Anna Kowalska" reads as AK and an address as A. */
function buildInitials(name: string): string {
  return name
    .split(/[\s.@_-]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

/** The platform role outranks the organization one; nothing when the operator has neither. */
function buildRoleLabel({ platformRole, organizationRole }: Access): string | null {
  if (platformRole === SUPERADMIN_ROLE) {
    return PLATFORM_ROLE_LABELS.superadmin;
  }

  return organizationRole ? ORGANIZATION_ROLE_LABELS[organizationRole] : null;
}

function SignedInSessionBar(): ReactElement | null {
  const { data: session } = authClient.useSession();
  const roleLabel = buildRoleLabel(useAccess());

  if (!session) {
    return null;
  }

  const name = session.user.name || session.user.email;

  return (
    <div className="flex flex-none flex-col gap-3 border-t border-border-rule px-6 py-4">
      <OrganizationSwitcher />
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex size-8 flex-none items-center justify-center bg-bg-alt text-caps-tiny text-fg-1"
        >
          {buildInitials(name)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Typography variant="body-sm" className="truncate text-fg-1">
            {name}
          </Typography>
          {roleLabel ? (
            <Typography variant="meta" className="truncate">
              {roleLabel}
            </Typography>
          ) : null}
        </div>
        <Button
          variant="quiet"
          size="md"
          aria-label="Sign out"
          title="Sign out"
          className="px-2"
          onClick={() => void authClient.signOut()}
        >
          <Logout aria-hidden className="size-5" />
        </Button>
      </div>
    </div>
  );
}

/** Sidebar footer naming the signed-in operator and offering sign-out. Empty when sign-in is off. */
export function SessionBar(): ReactElement | null {
  if (!isAuthEnabled()) {
    return null;
  }

  return <SignedInSessionBar />;
}
