import type { IncomingHttpHeaders } from 'node:http';
import type { AdminPermission, OrganizationRole } from './domain/admin-permissions';

export const ADMIN_SESSION_VERIFIER = Symbol('ADMIN_SESSION_VERIFIER');

export type AdminSession = {
  userId: string;
  email: string;
  /** `user.role` from the admin plugin. */
  platformRole: string | null;
  activeOrganizationId: string | null;
  /** Set until the operator replaces a password they did not choose (ADR 0074). */
  passwordChangeRequired: boolean;
};

export interface AdminSessionVerifierPort {
  /** `null` means no valid session. Throws {@link AdminSessionVerifierUnavailableError} when the store is unreachable. */
  resolve(headers: IncomingHttpHeaders): Promise<AdminSession | null>;
  /** Whether the session's member role in its active organization holds every permission named. */
  hasPermission(
    headers: IncomingHttpHeaders,
    permissions: readonly AdminPermission[],
  ): Promise<boolean>;
  /** The session's role in its active organization; `null` with no active organization or membership. */
  resolveOrganizationRole(headers: IncomingHttpHeaders): Promise<OrganizationRole | null>;
}

/**
 * The session could not be checked at all because the auth store was unreachable. Nothing is
 * known about the caller either way, so it must not be reported as a rejected credential.
 */
export class AdminSessionVerifierUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminSessionVerifierUnavailableError';
  }
}
