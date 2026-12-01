import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessContext, type Access } from '@/lib/use-access';
import { PermissionGate } from './PermissionGate';

const MEMBER: Access = {
  can: (permission) => permission === 'workflow:publish',
  canInOrganization: (permission) => permission === 'member:update',
  isSuperadmin: false,
  organizationRole: 'manager',
  platformRole: null,
};

const queryFn = vi.fn(() => Promise.resolve('secret'));

function Probe() {
  useQuery({ queryKey: ['gated'], queryFn });
  return <p>gated content</p>;
}

function renderGate(gate: ReactElement, access: Access = MEMBER) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AccessContext.Provider value={access}>{gate}</AccessContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PermissionGate', () => {
  it('mounts its children for an engine statement the operator holds', () => {
    renderGate(
      <PermissionGate requires="workflow:publish" fallback="hidden">
        <p>publish</p>
      </PermissionGate>,
    );

    expect(screen.getByText('publish')).toBeInTheDocument();
  });

  it('checks organization statements and the platform role through the same prop', () => {
    renderGate(
      <>
        <PermissionGate requires="member:update" fallback="hidden">
          <p>change role</p>
        </PermissionGate>
        <PermissionGate requires="member:delete" fallback="hidden">
          <p>remove member</p>
        </PermissionGate>
        <PermissionGate requires="superadmin" fallback="hidden">
          <p>platform</p>
        </PermissionGate>
      </>,
    );

    expect(screen.getByText('change role')).toBeInTheDocument();
    expect(screen.queryByText('remove member')).not.toBeInTheDocument();
    expect(screen.queryByText('platform')).not.toBeInTheDocument();
  });

  it('renders nothing for a hidden fallback', () => {
    const { container } = renderGate(
      <PermissionGate requires="connector:write" fallback="hidden">
        <p>save</p>
      </PermissionGate>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('renders "No access to …" under the page header for a denied fallback', () => {
    renderGate(
      <PermissionGate
        requires="connector:read"
        fallback="denied"
        subject="connectors"
        header={<h1>Connectors</h1>}
      >
        <p>connector list</p>
      </PermissionGate>,
    );

    expect(screen.getByRole('heading', { name: 'Connectors' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No access to connectors' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your account is signed in but is not assigned a role that may view connectors.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('connector list')).not.toBeInTheDocument();
  });

  it('never runs the queryFn of a denied child', () => {
    renderGate(
      <PermissionGate requires="connector:read" fallback="denied" subject="connectors">
        <Probe />
      </PermissionGate>,
    );

    expect(queryFn).not.toHaveBeenCalled();
  });

  it('runs the queryFn of an allowed child', () => {
    renderGate(
      <PermissionGate requires="workflow:publish" fallback="hidden">
        <Probe />
      </PermissionGate>,
    );

    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
