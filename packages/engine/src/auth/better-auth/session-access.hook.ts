import { hasSuperadminRole } from '../domain/admin-permissions';
import { filterPendingInvitations, type InviteOnlyLookups } from './invite-only.hook';

export const NO_ORGANIZATION_ACCESS_CODE = 'NO_ORGANIZATION_ACCESS';
export const NO_ORGANIZATION_ACCESS_MESSAGE = 'Your account has no access to any organization.';

export interface SessionAccessLookups extends InviteOnlyLookups {
  /** The email and platform role of the user the session is for, or null when there is none. */
  findSessionUser(userId: string): Promise<{ email: string; role: string | null } | null>;
  hasMembership(userId: string): Promise<boolean>;
}

/** One attempt to create a session row, as `databaseHooks.session.create.before` sees it. */
export interface SessionCreationAttempt {
  readonly userId: string;
  /** False for a direct `auth.api.*` call from the engine, which carries no HTTP request. */
  readonly hasRequest: boolean;
}

/**
 * Whether a session may be created. A super admin, a member of an organization, or someone with a
 * pending invitation (an invitee signs up or in before accepting) may; anyone else has no
 * organization to work in. Runs after better-auth verified the credentials, so a refusal reveals
 * nothing to someone without the password.
 */
export async function judgeSessionCreation(
  attempt: SessionCreationAttempt,
  lookups: SessionAccessLookups,
  now: Date = new Date(),
): Promise<boolean> {
  if (!attempt.hasRequest) {
    return true;
  }

  const user = await lookups.findSessionUser(attempt.userId);

  if (!user) {
    return false;
  }

  if (hasSuperadminRole(user.role) || (await lookups.hasMembership(attempt.userId))) {
    return true;
  }

  return filterPendingInvitations(await lookups.findInvitations(user.email), now).length > 0;
}
