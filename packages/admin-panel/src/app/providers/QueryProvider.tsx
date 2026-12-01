import type { ReactElement, ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { handleUnauthorized } from '@/services/auth/session-cache';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { refreshAccess } from './AuthProvider/AccessProvider/refresh-access';

const queryClient = createQueryClient({
  onUnauthorized: handleUnauthorized,
  onPermissionMissing: refreshAccess,
});

export interface QueryProviderProps {
  children: ReactNode;
}

/** Supplies the shared React Query client to the component tree. */
export function QueryProvider({ children }: QueryProviderProps): ReactElement {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
