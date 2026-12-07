import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ApiError } from '@/services/api/api-error';
import {
  fetchAdminCustomers,
  type AdminCustomer,
  type AdminCustomerQueryFilters,
} from '@/api/customers/admin-customers';
import { CustomersPage } from './CustomersPage';

vi.mock('@/api/customers/admin-customers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/customers/admin-customers')>();
  return { ...actual, fetchAdminCustomers: vi.fn() };
});

const mockedFetch = vi.mocked(fetchAdminCustomers);

function queryFilters(
  overrides: Partial<AdminCustomerQueryFilters> = {},
): AdminCustomerQueryFilters {
  return { page: 1, limit: 20, search: null, ...overrides };
}

const WITH_STATUS: AdminCustomer = {
  id: '11111111-1111-4111-8111-111111111111',
  externalId: 'ext-1',
  createdAt: '2026-07-01T12:00:00.000Z',
  latestOnboarding: {
    id: '22222222-2222-4222-8222-222222222222',
    status: 'approved',
    createdAt: '2026-07-02T12:00:00.000Z',
  },
};

const WITHOUT_ONBOARDING: AdminCustomer = {
  id: '33333333-3333-4333-8333-333333333333',
  externalId: null,
  createdAt: '2026-07-03T12:00:00.000Z',
  latestOnboarding: null,
};

function result(records: AdminCustomer[], total = records.length) {
  return {
    records,
    pagination: { page: 1, limit: 20, total, totalPages: total > 0 ? 1 : 0 },
  };
}

function renderPage(initialPath = '/customers') {
  window.history.replaceState(null, '', initialPath);
  return render(
    <BrowserRouter>
      <NuqsAdapter>
        <QueryClientProvider client={createQueryClient()}>
          <CustomersPage eyebrow="Monitor" title="Customers" />
        </QueryClientProvider>
      </NuqsAdapter>
    </BrowserRouter>,
  );
}

beforeEach(() => {
  mockedFetch.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('CustomersPage', () => {
  it('shows a loading status and disabled controls while the request is pending', () => {
    mockedFetch.mockReturnValueOnce(new Promise(() => undefined));

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading customers…');
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBeDisabled();
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
  });

  it('renders a row with a status chip and a row with "No onboarding"', async () => {
    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS, WITHOUT_ONBOARDING]));

    renderPage();

    expect(await screen.findByText('Showing 1–2 of 2 customers.')).toBeVisible();
    expect(mockedFetch).toHaveBeenCalledWith(queryFilters());
    const table = within(screen.getByRole('table'));
    expect(table.getByText(WITH_STATUS.id)).toBeInTheDocument();
    expect(table.getByText('ext-1')).toBeInTheDocument();
    expect(table.getByText('1 Jul 2026')).toBeInTheDocument();
    expect(table.getByText('Approved')).toBeInTheDocument();
    expect(table.getByText('Not set')).toBeInTheDocument();
    expect(table.getByText('No onboarding')).toBeInTheDocument();
  });

  it('links each row to the customer details page, carrying the list search', async () => {
    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS]));

    renderPage('/customers?search=ext');

    const link = await screen.findByRole('link', { name: WITH_STATUS.id });
    expect(link).toHaveAttribute('href', `/customers/${WITH_STATUS.id}?search=ext`);
  });

  it('shows the empty state when there are no customers and no search', async () => {
    mockedFetch.mockResolvedValueOnce(result([]));

    renderPage();

    const results = screen.getByRole('region', { name: 'Customers results' });
    expect(await within(results).findByText('No customers yet')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
  });

  it('shows the no-match state for a search and resets it', async () => {
    const user = userEvent.setup();
    mockedFetch.mockResolvedValueOnce(result([]));
    renderPage('/customers?search=zzz');
    const results = screen.getByRole('region', { name: 'Customers results' });
    await within(results).findByText('No customers match "zzz"');

    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS]));
    await user.click(within(results).getByRole('button', { name: 'Reset filters' }));

    await waitFor(() => {
      expect(mockedFetch).toHaveBeenNthCalledWith(2, queryFilters());
    });
    expect(await screen.findByText('Showing 1–1 of 1 customers.')).toBeVisible();
    await waitFor(() => {
      expect(window.location.search).toBe('');
    });
  });

  it('shows a failure and refetches on Retry', async () => {
    const user = userEvent.setup();
    mockedFetch.mockRejectedValueOnce(new ApiError('Failed to fetch'));
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load customers');

    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS]));
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Showing 1–1 of 1 customers.')).toBeVisible();
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it('writes ?search= and resets the page when a search is submitted', async () => {
    const user = userEvent.setup();
    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS], 41));
    renderPage('/customers?page=2');
    await screen.findByText(/customers\.$/);

    mockedFetch.mockResolvedValueOnce(result([WITH_STATUS]));
    await user.type(screen.getByLabelText('Customer ID or external ID'), 'ext-1');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetch).toHaveBeenLastCalledWith(queryFilters({ search: 'ext-1' }));
    });
    expect(window.location.search).toBe('?search=ext-1');
  });
});
