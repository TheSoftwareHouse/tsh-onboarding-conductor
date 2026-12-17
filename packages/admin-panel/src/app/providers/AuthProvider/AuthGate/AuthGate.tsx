import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sessionQueries } from '@/api/session/session-queries';
import type { AdminSession } from '@/api/session/session';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { StatusRegion } from '@/components/ui/StatusRegion/StatusRegion';
import { authClient } from '@/services/auth/auth-client';
import { isAuthEnabled } from '@/services/auth/auth-config';
import { AccessProvider } from '../AccessProvider/AccessProvider';
import { AuthShell } from './AuthShell/AuthShell';
import { ChangePasswordRequired } from './ChangePasswordRequired/ChangePasswordRequired';
import { RESET_PASSWORD_PATH, ResetPassword } from './ResetPassword/ResetPassword';
import { SignInPage } from './SignInPage/SignInPage';
import { TwoFactorChallenge } from './TwoFactorChallenge/TwoFactorChallenge';

export interface AuthGateProps {
  children: ReactNode;
}

/** Loads what the operator may do once per session, and mounts the app only when it is there. */
function AccessGate({ children }: AuthGateProps): ReactElement {
  const { data, error, refetch } = useQuery(sessionQueries.current());
  // A reset after a role or organization change empties the query until the new answer lands;
  // the last one stays on screen meanwhile, so the shell never flashes.
  const [access, setAccess] = useState<AdminSession | undefined>(data);

  if (data && data !== access) {
    setAccess(data);
  }

  if (!access) {
    return (
      <AuthShell>
        {error ? (
          <LoadFailure error={error} subject="your access" onRetry={() => void refetch()} />
        ) : (
          <StatusRegion>Signing in&#8230;</StatusRegion>
        )}
      </AuthShell>
    );
  }

  // The engine refuses every other admin call until the change is made, so nothing mounts before it.
  if (access.passwordChangeRequired) {
    return <ChangePasswordRequired />;
  }

  return <AccessProvider access={access}>{children}</AccessProvider>;
}

function SignedInGate({ children }: AuthGateProps): ReactElement {
  const { data: session, isPending, error } = authClient.useSession();
  const [isChallenged, setIsChallenged] = useState(false);
  // better-auth flags a refetch (after every sign-in) as pending too, with the old data still
  // there; only the first load may replace the screen, or a half-typed 2FA code is wiped.
  const [hasLoaded, setHasLoaded] = useState(false);

  if (!isPending && !hasLoaded) {
    setHasLoaded(true);
  }

  // The challenge flag describes one operator's sign-in; it must not outlive it and greet the next
  // one. Reset on the signed-in -> signed-out edge only.
  const [wasSignedIn, setWasSignedIn] = useState(false);
  const isSignedIn = Boolean(session);

  if (isSignedIn !== wasSignedIn) {
    setWasSignedIn(isSignedIn);

    if (!isSignedIn) {
      setIsChallenged(false);
    }
  }

  if (isPending && !hasLoaded) {
    return (
      <AuthShell>
        <StatusRegion>Signing in&#8230;</StatusRegion>
      </AuthShell>
    );
  }

  if (!session) {
    return isChallenged ? (
      <TwoFactorChallenge
        onVerified={() => setIsChallenged(false)}
        onCancel={() => setIsChallenged(false)}
      />
    ) : (
      <SignInPage
        error={error?.message ?? null}
        onTwoFactorRequired={() => setIsChallenged(true)}
      />
    );
  }

  return <AccessGate>{children}</AccessGate>;
}

/**
 * Renders the panel only for a signed-in operator. This gate decides whether the UI appears;
 * the engine's own session check is what actually protects the data.
 */
export function AuthGate({ children }: AuthGateProps): ReactElement {
  if (!isAuthEnabled()) {
    return <AccessProvider>{children}</AccessProvider>;
  }

  // Sits above the router, so the mailed reset link is matched on the raw location.
  if (window.location.pathname.replace(/\/+$/, '') === RESET_PASSWORD_PATH) {
    return <ResetPassword />;
  }

  return <SignedInGate>{children}</SignedInGate>;
}
