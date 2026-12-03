import type { ReactElement, ReactNode } from 'react';
import { ErrorState } from '@/components/ui/ErrorState/ErrorState';
import { meetsRequirement, useAccess, type AccessRequirement } from '@/lib/use-access';

interface PermissionGateBaseProps {
  requires: AccessRequirement;
  children: ReactNode;
}

interface HiddenGateProps extends PermissionGateBaseProps {
  /** A section or action the operator may not use renders nothing. */
  fallback: 'hidden';
}

interface DeniedGateProps extends PermissionGateBaseProps {
  /** A page the operator may not open renders "No access to …". */
  fallback: 'denied';
  /** Completes "No access to …", lower case, e.g. "connectors". */
  subject: string;
  /** The page's own header, kept above the state. */
  header?: ReactNode;
}

export type PermissionGateProps = HiddenGateProps | DeniedGateProps;

/**
 * Mounts its children only when the operator meets `requires`, so a forbidden area never runs its
 * queries. Cosmetic: the engine's own check is what enforces it.
 */
export function PermissionGate(props: PermissionGateProps): ReactElement | null {
  const access = useAccess();

  if (meetsRequirement(access, props.requires)) {
    return <>{props.children}</>;
  }

  if (props.fallback === 'hidden') {
    return null;
  }

  return (
    <>
      {props.header}
      <ErrorState
        kind="denied"
        title={`No access to ${props.subject}`}
        body={`Your account is signed in but is not assigned a role that may view ${props.subject}.`}
      />
    </>
  );
}
