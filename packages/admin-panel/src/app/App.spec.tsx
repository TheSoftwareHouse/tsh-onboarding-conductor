import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnginePermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { routes } from './App';

vi.mock('@/services/auth/auth-client', () => ({ authClient: {} }));
vi.mock('./accept-invitation/AcceptInvitationPage', () => ({ AcceptInvitationPage: () => null }));
vi.mock('./providers/AuthProvider/AuthGate/AuthGate', () => ({
  AuthGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./layout/AdminLayout', () => ({ AdminLayout: () => <Outlet /> }));
vi.mock('./connectors/ConnectorsPage', () => ({ ConnectorsPage: () => <p>Connectors page</p> }));
vi.mock('./audit/AuditPage', () => ({ AuditPage: () => <p>Audit page</p> }));
vi.mock('./workflows/details/WorkflowDetailsPage', () => ({
  WorkflowDetailsPage: () => <p>Workflow details page</p>,
}));

const MANAGER_PERMISSIONS: readonly EnginePermission[] = ['workflow:read', 'onboarding:read'];

function accessOf(role: 'admin' | 'manager'): Access {
  return {
    can: (permission) => role === 'admin' || MANAGER_PERMISSIONS.includes(permission),
    canInOrganization: () => role === 'admin',
    isSuperadmin: false,
    organizationRole: role,
    platformRole: null,
  };
}

function renderAt(path: string, role: 'admin' | 'manager'): void {
  render(
    <AccessContext.Provider value={accessOf(role)}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </AccessContext.Provider>,
  );
}

afterEach(cleanup);

describe('App routes', () => {
  it('shows a manager no access to connectors under the page header', () => {
    renderAt('/connectors', 'manager');

    expect(screen.getByRole('heading', { name: 'Connectors' })).toBeInTheDocument();
    expect(screen.getByText('No access to connectors')).toBeInTheDocument();
    expect(screen.queryByText('Connectors page')).not.toBeInTheDocument();
  });

  it('shows a manager no access to logs', () => {
    renderAt('/audit', 'manager');

    expect(screen.getByText('No access to logs')).toBeInTheDocument();
  });

  it('mounts the workflow details page for a manager', () => {
    renderAt('/workflows/wf-1', 'manager');

    expect(screen.getByText('Workflow details page')).toBeInTheDocument();
  });

  it('mounts the connectors page for an admin', () => {
    renderAt('/connectors', 'admin');

    expect(screen.getByText('Connectors page')).toBeInTheDocument();
  });
});
