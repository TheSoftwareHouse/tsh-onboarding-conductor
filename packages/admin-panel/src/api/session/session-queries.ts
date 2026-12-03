import { queryOptions } from '@tanstack/react-query';
import { fetchAdminSession } from './session';

/** Sibling module to `session.ts` on purpose, so `vi.mock('@/api/session/session')` still intercepts `current`'s cross-module `queryFn` call. */
export const sessionQueries = {
  all: () => ['session'] as const,
  current: () =>
    queryOptions({
      queryKey: [...sessionQueries.all(), 'current'],
      queryFn: () => fetchAdminSession(),
    }),
};
