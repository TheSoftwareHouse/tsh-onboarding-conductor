import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessContext, type Access } from '@/lib/use-access';
import { ApiError } from '@/services/api/api-error';
import {
  fetchAgreementFamilies,
  type AgreementFamiliesPage,
  type AgreementFamily,
  type AgreementFamilyQueryFilters,
} from '@/api/agreements/agreement-families';
import { AgreementsPage } from './AgreementsPage';
import { AGREEMENTS_PAGE_SIZE } from './utils/filter-agreements';

vi.mock('@/api/agreements/agreement-families', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/agreements/agreement-families')>();

  return { ...actual, fetchAgreementFamilies: vi.fn() };
});

const mockedFetchAgreementFamilies = vi.mocked(fetchAgreementFamilies);

const ALL_ACCESS: Access = {
  can: () => true,
  canInOrganization: () => true,
  isSuperadmin: false,
  organizationRole: 'admin',
  platformRole: null,
};

let access: Access = ALL_ACCESS;

function defaultQueryFilters(
  overrides: Partial<AgreementFamilyQueryFilters> = {},
  page = 1,
): AgreementFamilyQueryFilters {
  return { page, limit: AGREEMENTS_PAGE_SIZE, search: null, type: null, ...overrides };
}

const DEFAULT_REQUEST = defaultQueryFilters();

const TERMS: AgreementFamily = {
  key: 'eu-b2c-terms',
  type: 'terms_and_conditions',
  currentVersion: 3,
  versionCount: 3,
  usedByCount: 6,
  lastPublishedAt: '2026-11-12T10:42:00.000Z',
};

const SINGLE_USE: AgreementFamily = {
  key: 'base-terms',
  type: 'privacy_notice',
  currentVersion: 1,
  versionCount: 1,
  usedByCount: 1,
  lastPublishedAt: '2026-08-18T09:10:00.000Z',
};

const UNUSED: AgreementFamily = {
  key: 'kyb-terms',
  type: 'terms_and_conditions',
  currentVersion: null,
  versionCount: 0,
  usedByCount: 0,
  lastPublishedAt: null,
};

function page(
  records: AgreementFamily[],
  overrides: Partial<AgreementFamiliesPage['pagination']> = {},
): AgreementFamiliesPage {
  return {
    records,
    pagination: {
      page: 1,
      limit: AGREEMENTS_PAGE_SIZE,
      total: records.length,
      totalPages: records.length > 0 ? 1 : 0,
      ...overrides,
    },
  };
}

function renderPage(initialPath = '/agreements', queryClient?: QueryClient): void {
  const client = queryClient ?? createQueryClient();

  // `BrowserRouter` shares `window.history` with the nuqs adapter, so seeding is one write.
  window.history.replaceState(null, '', initialPath);

  render(
    <BrowserRouter>
      <NuqsAdapter>
        <QueryClientProvider client={client}>
          <AccessContext.Provider value={access}>
            <AgreementsPage eyebrow="Build" title="Agreements" />
          </AccessContext.Provider>
        </QueryClientProvider>
      </NuqsAdapter>
    </BrowserRouter>,
  );
}

async function renderReady(
  records: AgreementFamily[],
  paginationOverrides: Partial<AgreementFamiliesPage['pagination']> = {},
): Promise<void> {
  mockedFetchAgreementFamilies.mockResolvedValueOnce(page(records, paginationOverrides));
  renderPage();
  await waitFor(() => {
    expect(screen.queryByText('Loading agreements…')).not.toBeInTheDocument();
  });
}

beforeEach(() => {
  mockedFetchAgreementFamilies.mockReset();
});

afterEach(() => {
  cleanup();
  access = ALL_ACCESS;
});

describe('AgreementsPage', () => {
  it('offers New agreement to an operator who may write agreements', async () => {
    await renderReady([TERMS]);

    expect(screen.getByRole('button', { name: 'New agreement' })).toBeInTheDocument();
  });

  it('hides New agreement without agreement:write', async () => {
    access = { ...ALL_ACCESS, can: (permission) => permission !== 'agreement:write' };

    await renderReady([TERMS]);

    expect(screen.queryByRole('button', { name: 'New agreement' })).not.toBeInTheDocument();
  });

  it('shows a loading status and disables controls while the initial request is pending', () => {
    mockedFetchAgreementFamilies.mockReturnValueOnce(new Promise(() => undefined));

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading agreements…');
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBeDisabled();
    expect(screen.getAllByRole('columnheader')).toHaveLength(7);
  });

  it('renders the columns, the key link and the type label for a row', async () => {
    await renderReady([TERMS]);

    expect(mockedFetchAgreementFamilies).toHaveBeenNthCalledWith(1, DEFAULT_REQUEST);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1–1 of 1 agreements.');
    expect(screen.getByRole('link', { name: 'eu-b2c-terms' })).toHaveAttribute(
      'href',
      '/agreements/eu-b2c-terms',
    );
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Terms and conditions')).toBeInTheDocument();
    expect(table.getByText('v3')).toBeInTheDocument();
    expect(table.getByText('6')).toBeInTheDocument();
    expect(table.getByText('workflows')).toBeInTheDocument();
  });

  it('uses the singular unit for one workflow and "Not used" for none', async () => {
    await renderReady([SINGLE_USE, UNUSED]);

    const table = within(screen.getByRole('table'));
    expect(table.getByText('workflow')).toBeInTheDocument();
    expect(table.getByText('Not used')).toBeInTheDocument();
    expect(table.getByText('Privacy notice')).toBeInTheDocument();
  });

  it('shows dashes for a family with no current version and no publication date', async () => {
    await renderReady([UNUSED]);

    expect(within(screen.getByRole('table')).getAllByText('—')).toHaveLength(2);
  });

  it('does not fetch until Apply filters is submitted, then sends search and type', async () => {
    const user = userEvent.setup();
    await renderReady([TERMS]);

    await user.type(screen.getByLabelText('Search'), 'terms');
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(await screen.findByRole('option', { name: 'Privacy notice' }));
    expect(mockedFetchAgreementFamilies).toHaveBeenCalledTimes(1);

    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([SINGLE_USE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAgreementFamilies).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAgreementFamilies).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ search: 'terms', type: 'privacy_notice' }),
    );
  });

  it('shows the no-match state with a reset action for a search that finds nothing', async () => {
    const user = userEvent.setup();
    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([]));
    renderPage('/agreements?search=zzz');
    const results = screen.getByRole('region', { name: 'Agreements results' });
    await within(results).findByText('No agreements match "zzz"');

    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([TERMS]));
    await user.click(within(results).getByRole('button', { name: 'Reset filters' }));

    await waitFor(() => {
      expect(mockedFetchAgreementFamilies).toHaveBeenNthCalledWith(2, DEFAULT_REQUEST);
    });
    expect(await screen.findByText('Showing 1–1 of 1 agreements.')).toBeVisible();
  });

  it('shows the no-match state for a type that narrows to nothing', async () => {
    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([]));
    renderPage('/agreements?type=privacy_notice');

    const results = screen.getByRole('region', { name: 'Agreements results' });
    expect(await within(results).findByText('No agreements match these filters')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveTextContent('Privacy notice');
  });

  it('shows the empty state when nothing narrows an empty result', async () => {
    await renderReady([]);

    const results = screen.getByRole('region', { name: 'Agreements results' });
    expect(within(results).getByRole('status')).toHaveTextContent('No agreements yet');
    expect(within(results).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /new agreement/i })).not.toBeInTheDocument();
  });

  it('shows the no-match state, without an action, past the last page', async () => {
    mockedFetchAgreementFamilies.mockResolvedValueOnce(
      page([], { page: 99, total: 5, totalPages: 1 }),
    );
    renderPage('/agreements?page=99');

    const results = screen.getByRole('region', { name: 'Agreements results' });
    await within(results).findByText('No agreements on this page');
    expect(within(results).queryByRole('button')).not.toBeInTheDocument();
  });

  it('steps to the next page through the pager', async () => {
    const user = userEvent.setup();
    await renderReady([TERMS], { total: 41, totalPages: 3 });

    mockedFetchAgreementFamilies.mockResolvedValueOnce(
      page([SINGLE_USE], { page: 2, total: 41, totalPages: 3 }),
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => {
      expect(mockedFetchAgreementFamilies).toHaveBeenNthCalledWith(2, defaultQueryFilters({}, 2));
    });
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Showing 21–40 of 41 agreements.');
    });
  });

  it('shows a failure state and refetches on Retry', async () => {
    const user = userEvent.setup();
    mockedFetchAgreementFamilies.mockRejectedValueOnce(new ApiError('Failed to fetch'));
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load agreements');
    expect(alert).toHaveTextContent('Failed to fetch');

    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([TERMS]));
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Showing 1–1 of 1 agreements.')).toBeVisible();
    expect(mockedFetchAgreementFamilies).toHaveBeenCalledTimes(2);
  });

  it('restores the criteria the URL carries into both the controls and the request', async () => {
    mockedFetchAgreementFamilies.mockResolvedValueOnce(page([TERMS]));
    renderPage('/agreements?search=terms&type=terms_and_conditions');

    await waitFor(() => {
      expect(mockedFetchAgreementFamilies).toHaveBeenCalledTimes(1);
    });
    expect(mockedFetchAgreementFamilies).toHaveBeenNthCalledWith(
      1,
      defaultQueryFilters({ search: 'terms', type: 'terms_and_conditions' }),
    );
    expect(screen.getByLabelText('Search')).toHaveValue('terms');
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveTextContent(
      'Terms and conditions',
    );
  });
});
