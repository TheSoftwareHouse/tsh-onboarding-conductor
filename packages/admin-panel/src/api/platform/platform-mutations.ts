import { mutationOptions } from '@/services/query-client/mutation-options';
import {
  banUser,
  revokeUserSessions,
  setUserPassword,
  setUserRole,
  unbanUser,
  type PlatformRole,
} from './platform';
import { organizationQueries } from '@/api/organization/organization-queries';
import { platformQueries } from './platform-queries';

const refreshUsers = () => [platformQueries.users()] as const;

/** Sibling module to `platform.ts` on purpose, so `vi.mock('@/api/platform/platform')` still intercepts the cross-module `mutationFn` calls. */
export const platformMutations = {
  setRole: () =>
    mutationOptions({
      mutationFn: (variables: { userId: string; role: PlatformRole }) =>
        setUserRole(variables.userId, variables.role),
      // The engine syncs the platform role into organization membership; an operator's own change resets the cache through the session signal.
      meta: { awaits: refreshUsers, invalidates: [organizationQueries.active().queryKey] },
    }),
  ban: () =>
    mutationOptions({
      mutationFn: (userId: string) => banUser(userId),
      meta: { awaits: refreshUsers },
    }),
  unban: () =>
    mutationOptions({
      mutationFn: (userId: string) => unbanUser(userId),
      meta: { awaits: refreshUsers },
    }),
  revokeSessions: () =>
    mutationOptions({
      mutationFn: (userId: string) => revokeUserSessions(userId),
    }),
  setPassword: () =>
    mutationOptions({
      mutationFn: (variables: { userId: string; password: string }) =>
        setUserPassword(variables.userId, variables.password),
    }),
};
