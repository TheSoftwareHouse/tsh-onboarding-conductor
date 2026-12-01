import type { QueryClient } from '@tanstack/react-query';
import { sessionQueries } from '@/api/session/session-queries';

/** Re-reads the operator's access after a `ADMIN_PERMISSION_MISSING`; a burst of refusals shares one read. */
export function refreshAccess(client: QueryClient): void {
  void client.invalidateQueries(
    { queryKey: sessionQueries.current().queryKey },
    { cancelRefetch: false },
  );
}
