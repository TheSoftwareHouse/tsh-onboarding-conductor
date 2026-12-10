import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AccessContext, type Access } from '@/lib/use-access';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ApiKeysTable } from './ApiKeysTable';

const keys = [
  { id: 'k-1', name: 'CI', start: 'osk_AbC', enabled: true, createdAt: new Date('2026-01-02') },
  { id: 'k-2', name: null, start: null, enabled: true, createdAt: new Date('2026-01-03') },
  {
    id: 'k-3',
    name: 'Paused',
    start: 'osk_Pau',
    enabled: false,
    createdAt: new Date('2026-01-04'),
  },
];

function renderTable(canRevoke: boolean) {
  const access: Access = {
    can: () => false,
    canInOrganization: (permission) => canRevoke && permission === 'apiKey:delete',
    isSuperadmin: false,
    organizationRole: 'admin',
    platformRole: null,
  };
  render(
    <AccessContext.Provider value={access}>
      <QueryClientProvider client={createQueryClient()}>
        <ApiKeysTable apiKeys={keys} />
      </QueryClientProvider>
    </AccessContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('ApiKeysTable', () => {
  it('shows label, start and created date for each key', () => {
    renderTable(true);

    expect(screen.getByText('CI')).toBeInTheDocument();
    expect(screen.getByText('osk_AbC…')).toBeInTheDocument();
    expect(screen.getByText('Unnamed key')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('marks a disabled key, which stays listed but no longer verifies', () => {
    renderTable(true);

    const [paused] = screen
      .getAllByRole('row')
      .filter((row) => row.textContent?.includes('Paused'));
    const [active] = screen.getAllByRole('row').filter((row) => row.textContent?.includes('CI'));

    expect(paused).toHaveTextContent('Disabled');
    expect(active).not.toHaveTextContent('Disabled');
  });

  it('opens the revoke confirmation naming the key', async () => {
    renderTable(true);

    await userEvent.click(screen.getByRole('button', { name: 'Revoke CI' }));

    expect(await screen.findByRole('dialog', { name: 'Revoke CI' })).toBeInTheDocument();
  });

  it('offers no revoke action without apiKey:delete', () => {
    renderTable(false);

    expect(screen.queryByRole('button', { name: /^Revoke/ })).not.toBeInTheDocument();
  });
});
