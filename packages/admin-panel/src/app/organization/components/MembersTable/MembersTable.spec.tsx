import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  removeMember,
  updateMemberRole,
  type OrganizationMember,
} from '@/api/organization/organization';
import type { OrganizationPermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { sessionQueries } from '@/api/session/session-queries';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { MembersTable } from './MembersTable';

vi.mock('@/api/organization/organization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/organization/organization')>()),
  updateMemberRole: vi.fn(),
  removeMember: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));

vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

// Base UI's popup does not open reliably in jsdom; a native select exercises the same props.
vi.mock('@/components/ui/Select/Select', () => ({
  Select: (props: {
    items: { value: string; label: string }[];
    value: string | null;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    'aria-label': string;
  }) => (
    <select
      aria-label={props['aria-label']}
      value={props.value ?? ''}
      disabled={props.disabled}
      onChange={(event) => props.onValueChange(event.target.value)}
    >
      {props.items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}));

const MEMBERS = [
  { id: 'm-1', role: 'admin', user: { name: 'Ann', email: 'ann@tsh.io' } },
  { id: 'm-2', role: 'manager', user: { name: 'Bob', email: 'bob@tsh.io' } },
] as unknown as OrganizationMember[];

function renderTable(
  access: Access = accessWith('member:update', 'member:delete'),
  members: readonly OrganizationMember[] = MEMBERS,
  client = createQueryClient(),
) {
  return render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={client}>
        <MembersTable members={members} />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
}

function accessWith(...held: OrganizationPermission[]): Access {
  return {
    can: () => false,
    canInOrganization: (permission) => held.includes(permission),
    isSuperadmin: false,
    organizationRole: 'manager',
    platformRole: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateMemberRole).mockResolvedValue({} as never);
  vi.mocked(removeMember).mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
});

describe('MembersTable', () => {
  it('lists each member with the current role selected', () => {
    renderTable();

    expect(screen.getByText('bob@tsh.io')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Role of ann@tsh.io' })).toHaveValue('admin');
  });

  it('changes a role and reports it', async () => {
    renderTable();

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Role of bob@tsh.io' }),
      'admin',
    );

    await waitFor(() => expect(updateMemberRole).toHaveBeenCalledWith('m-2', 'admin'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('bob@tsh.io is now Admin'));
  });

  it('refetches the operator access after a role change and after a removal', async () => {
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    renderTable(undefined, MEMBERS, client);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Role of bob@tsh.io' }),
      'admin',
    );
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: sessionQueries.current().queryKey }),
    );

    invalidate.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Remove bob@tsh.io' }));
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: sessionQueries.current().queryKey }),
    );
  });

  it('offers Admin and Manager, never Owner', () => {
    renderTable();

    const picker = screen.getByRole('combobox', { name: 'Role of bob@tsh.io' });
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Admin', 'Manager']);
  });

  it('shows a granted super admin as text with no picker or Remove', () => {
    const granted = [
      { id: 'm-3', role: 'admin', superadminGrant: true, user: { name: 'Su', email: 'su@tsh.io' } },
    ] as unknown as OrganizationMember[];
    renderTable(undefined, granted);

    expect(screen.getByText('Super admin')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Role of su@tsh.io' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove su@tsh.io' })).not.toBeInTheDocument();
  });

  it('reports a refused role change', async () => {
    vi.mocked(updateMemberRole).mockRejectedValue(new Error('Not allowed'));
    renderTable();

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Role of bob@tsh.io' }),
      'admin',
    );

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Role not changed', 'Not allowed'),
    );
  });

  it('removes a member and reports it', async () => {
    renderTable();

    await userEvent.click(screen.getByRole('button', { name: 'Remove bob@tsh.io' }));

    await waitFor(() => expect(removeMember).toHaveBeenCalledWith('m-2'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('bob@tsh.io removed'));
  });

  it('reports a refused removal', async () => {
    vi.mocked(removeMember).mockRejectedValue(new Error('Last admin'));
    renderTable();

    await userEvent.click(screen.getByRole('button', { name: 'Remove ann@tsh.io' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Member not removed', 'Last admin'),
    );
  });

  it('shows a member the list with plain roles and no management controls', () => {
    renderTable(accessWith());

    expect(screen.getByText('bob@tsh.io')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Actions')).not.toBeInTheDocument();
  });

  it('hides the role picker without member:update and keeps remove', () => {
    renderTable(accessWith('member:delete'));

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove bob@tsh.io' })).toBeInTheDocument();
  });

  it('hides remove without member:delete and keeps the role picker', () => {
    renderTable(accessWith('member:update'));

    expect(screen.getByRole('combobox', { name: 'Role of bob@tsh.io' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
  });
});
