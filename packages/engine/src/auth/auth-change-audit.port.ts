import type { AuthChangeAuditInput } from '../audit/audit.types';

export const AUTH_CHANGE_AUDIT = Symbol('AUTH_CHANGE_AUDIT');

/** One user change better-auth made, as the audit trail records it. */
export type AuthChangeEvent = AuthChangeAuditInput;

/** Records a user change, or a list of them in one write; callers do not await it, and a failed write must never fail the call. */
export interface AuthChangeAuditPort {
  record(event: AuthChangeEvent | AuthChangeEvent[]): Promise<void>;
}
