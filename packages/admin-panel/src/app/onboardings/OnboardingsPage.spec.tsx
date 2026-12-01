import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import { StrictMode } from 'react';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PAGE_SIZE } from '@/lib/pagination';
import { AccessContext, type Access } from '@/lib/use-access';
import { OnboardingsPage } from './OnboardingsPage';
import { PENDING_CONNECTOR_ERROR_MESSAGE } from './utils/filter-admin-onboardings';
import { ApiError } from '@/services/api/api-error';
import {
  fetchAdminOnboardings,
  type AdminOnboardingQueryFilters,
  type AdminOnboardingsPage as AdminOnboardingsPageResult,
  type AdminOnboardingSummary,
} from '@/api/onboardings/admin-onboardings';
import {
  AdminOnboardingsExportError,
  fetchAdminOnboardingsCsv,
} from '@/api/onboardings/onboardings-export';
import {
  fetchAdminWorkflows,
  type AdminWorkflowsPage,
  type AdminWorkflowSummary,
} from '@/api/workflows/admin-workflows';
import { fetchWorkflowVersions } from '@/api/workflows/workflow-versions';
import { showErrorToast } from '@/components/ui/Toast/toast-manager';
import { downloadFile } from '@/lib/download-file';

vi.mock('@/api/onboardings/admin-onboardings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/onboardings/admin-onboardings')>();

  return {
    ...actual,
    fetchAdminOnboardings: vi.fn(),
  };
});

vi.mock('@/api/onboardings/onboardings-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/onboardings/onboardings-export')>();

  return {
    ...actual,
    fetchAdminOnboardingsCsv: vi.fn(),
  };
});

vi.mock('@/api/workflows/admin-workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/workflows/admin-workflows')>();

  return { ...actual, fetchAdminWorkflows: vi.fn() };
});

vi.mock('@/api/workflows/workflow-versions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/workflows/workflow-versions')>();

  return { ...actual, fetchWorkflowVersions: vi.fn() };
});

vi.mock('@/lib/download-file', () => ({ downloadFile: vi.fn() }));

vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showErrorToast: vi.fn(),
}));

const mockedFetchAdminOnboardings = vi.mocked(fetchAdminOnboardings);
const mockedFetchCsv = vi.mocked(fetchAdminOnboardingsCsv);
const mockedFetchWorkflows = vi.mocked(fetchAdminWorkflows);
const mockedFetchVersions = vi.mocked(fetchWorkflowVersions);
const mockedDownloadFile = vi.mocked(downloadFile);
const mockedShowErrorToast = vi.mocked(showErrorToast);

/** The normalized query filters a committed page carries, defaulting to an unfiltered first page. */
function defaultQueryFilters(
  overrides: Partial<AdminOnboardingQueryFilters> = {},
  page = 1,
): AdminOnboardingQueryFilters {
  return {
    page,
    limit: DEFAULT_PAGE_SIZE,
    status: null,
    workflowId: null,
    workflowVersion: null,
    currentStep: null,
    onboardingId: null,
    parked: null,
    pendingConnectorId: null,
    parkedBefore: null,
    ...overrides,
  };
}

/** What the page requests for the default, unfiltered first page. */
const DEFAULT_REQUEST = defaultQueryFilters();

const RECORD_ONE: AdminOnboardingSummary = {
  onboardingId: '018f1e2a-1111-7000-8000-000000000001',
  workflowId: 'kyc-basic',
  workflowVersion: 1,
  status: 'awaiting_user',
  currentStep: 'collect-documents',
  expiresAt: '2026-08-01T00:00:00.000Z',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-02T00:00:00.000Z',
  completedAt: null,
  scores: {},
  pendingConnector: null,
};

const RECORD_TWO: AdminOnboardingSummary = {
  onboardingId: '018f1e2a-2222-7000-8000-000000000002',
  workflowId: 'kyc-advanced',
  workflowVersion: 2,
  status: 'approved',
  currentStep: null,
  expiresAt: null,
  createdAt: 'not-a-real-date',
  updatedAt: '2026-07-03T00:00:00.000Z',
  completedAt: '2026-07-04T00:00:00.000Z',
  scores: {},
  pendingConnector: null,
};

function page(
  records: AdminOnboardingSummary[],
  overrides: Partial<AdminOnboardingsPageResult['pagination']> = {},
): AdminOnboardingsPageResult {
  return {
    records,
    pagination: {
      page: 1,
      limit: DEFAULT_PAGE_SIZE,
      total: records.length,
      totalPages: records.length > 0 ? 1 : 0,
      ...overrides,
    },
  };
}

function workflowSummary(workflowId: string, name: string): AdminWorkflowSummary {
  return {
    workflowId,
    name,
    scope: 'users',
    servingVersion: 1,
    versionCount: 2,
    draftCount: 0,
    inProgressCount: 0,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

const WORKFLOWS_PAGE: AdminWorkflowsPage = {
  records: [
    workflowSummary('kyc-basic', 'KYC Basic'),
    workflowSummary('kyc-advanced', 'KYC Advanced'),
  ],
  pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
};

const VERSIONS = [
  {
    version: 3,
    status: 'draft',
    createdAt: '2026-07-03T00:00:00.000Z',
    updatedAt: '2026-07-03T00:00:00.000Z',
  },
  {
    version: 2,
    status: 'published',
    createdAt: '2026-07-02T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
  },
  {
    version: 1,
    status: 'retired',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  },
] as const;

type User = ReturnType<typeof userEvent.setup>;

/** Opens the Workflow combobox and picks the item with this name. */
async function pickWorkflow(user: User, name: string): Promise<void> {
  await user.click(screen.getByLabelText('Workflow'));
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

/** Picks a version by its option text once the select has enabled. */
async function pickVersion(user: User, optionName: string): Promise<void> {
  const select = screen.getByLabelText('Workflow version');
  await waitFor(() => {
    expect(select).toBeEnabled();
  });
  await user.click(select);
  await user.click(await screen.findByRole('option', { name: optionName }));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        refetchOnMount: (query) => query.state.isInvalidated,
      },
    },
  });
}

/** An access holding exactly `permissions`, for specs; everything by default. */
function accessWith(permissions?: string[]): Access {
  const allowed = (permission: string): boolean =>
    permissions === undefined || permissions.includes(permission);

  return {
    can: allowed,
    canInOrganization: allowed,
    isSuperadmin: false,
    organizationRole: null,
    platformRole: null,
  };
}

function renderPage(
  queryClient?: QueryClient,
  initialPath = '/onboardings',
  permissions?: string[],
): ReturnType<typeof render> {
  const client = queryClient ?? createTestQueryClient();

  // `BrowserRouter` reads and writes the same `window.history` the nuqs react-router adapter
  // does, matching production - so seeding is a single write before render, and both a `<Link>`
  // tab click and a nuqs commit are observed by the other.
  window.history.replaceState(null, '', initialPath);

  // Rows link to the details page, and the committed criteria live in the URL, so the page needs
  // a router context.
  return render(
    <AccessContext.Provider value={accessWith(permissions)}>
      <BrowserRouter>
        <NuqsAdapter>
          <QueryClientProvider client={client}>
            <OnboardingsPage eyebrow="Monitor" title="Onboardings" />
          </QueryClientProvider>
        </NuqsAdapter>
      </BrowserRouter>
    </AccessContext.Provider>,
  );
}

async function renderReady(
  records: AdminOnboardingSummary[],
  paginationOverrides: Partial<AdminOnboardingsPageResult['pagination']> = {},
): Promise<void> {
  mockedFetchAdminOnboardings.mockResolvedValueOnce(page(records, paginationOverrides));
  renderPage();
  await waitFor(() => {
    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
  });
  expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(1, DEFAULT_REQUEST);
  await waitFor(() => {
    expect(screen.queryByText('Loading onboardings…')).not.toBeInTheDocument();
  });
}

beforeEach(() => {
  mockedFetchAdminOnboardings.mockReset();
  mockedFetchCsv.mockReset();
  mockedFetchWorkflows.mockReset();
  mockedFetchWorkflows.mockResolvedValue(WORKFLOWS_PAGE);
  mockedFetchVersions.mockReset();
  mockedFetchVersions.mockResolvedValue([...VERSIONS]);
  mockedDownloadFile.mockReset();
  mockedShowErrorToast.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('OnboardingsPage', () => {
  it('shows a loading status and disables controls while the initial request is pending', async () => {
    const { promise } = deferred<Awaited<ReturnType<typeof fetchAdminOnboardings>>>();
    mockedFetchAdminOnboardings.mockReturnValueOnce(promise);

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading onboardings…');
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeDisabled();
    expect(screen.getAllByRole('columnheader')).toHaveLength(9);
    expect(screen.queryByRole('navigation', { name: 'Onboarding pages' })).not.toBeInTheDocument();
  });

  it('issues exactly one request under StrictMode despite its development-only double effect invocation', async () => {
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    window.history.replaceState(null, '', '/onboardings');

    render(
      <StrictMode>
        <AccessContext.Provider value={accessWith()}>
          <BrowserRouter>
            <NuqsAdapter>
              <QueryClientProvider client={createTestQueryClient()}>
                <OnboardingsPage eyebrow="Monitor" title="Onboardings" />
              </QueryClientProvider>
            </NuqsAdapter>
          </BrowserRouter>
        </AccessContext.Provider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Showing 1 of 1 onboardings (page 1 of 1).',
      );
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(1, DEFAULT_REQUEST);
  });

  it('links each row to the onboarding it lists, so an operator can open it', async () => {
    await renderReady([RECORD_ONE]);

    expect(screen.getByRole('link', { name: RECORD_ONE.onboardingId })).toHaveAttribute(
      'href',
      `/onboardings/${RECORD_ONE.onboardingId}`,
    );
  });

  it('restores the criteria the URL carries into both the controls and the request', async () => {
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_TWO]));
    renderPage(undefined, '/onboardings?status=approved&workflowId=kyc-advanced&page=2');

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    });
    // The list an operator left is the list they come back to: same request, same controls.
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      1,
      defaultQueryFilters({ status: 'approved', workflowId: 'kyc-advanced' }, 2),
    );
    expect(screen.getByRole('link', { name: /^Approved\b/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await waitFor(() => {
      expect(screen.getByLabelText('Workflow')).toHaveValue('KYC Advanced');
    });
  });

  it('hands its criteria to the row link, so the details page can come back to them', async () => {
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, '/onboardings?status=awaiting_user');

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByRole('link', { name: RECORD_ONE.onboardingId })).toHaveAttribute(
      'href',
      `/onboardings/${RECORD_ONE.onboardingId}?status=awaiting_user`,
    );
  });

  it('renders lifecycle-safe columns for populated rows, including invalid-date fallback', async () => {
    await renderReady([RECORD_ONE, RECORD_TWO]);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 2 of 2 onboardings (page 1 of 1).',
    );
    expect(screen.getAllByRole('columnheader')).toHaveLength(9);
    expect(screen.getByText(RECORD_ONE.onboardingId)).toBeInTheDocument();
    expect(screen.getByText('collect-documents')).toBeInTheDocument();
    expect(screen.getAllByText('-').length).toBeGreaterThan(0);
    expect(screen.getByText('Invalid date')).toBeInTheDocument();
  });

  it('shows a successful-empty state when the engine returns no records', async () => {
    await renderReady([]);

    const results = screen.getByRole('region', { name: 'Onboardings results' });
    expect(within(results).getByRole('status')).toHaveTextContent('No onboardings yet');
    expect(within(results).getByRole('status')).toHaveTextContent(
      'Onboardings appear here once an applicant starts a workflow.',
    );
    expect(within(results).getAllByRole('columnheader')).toHaveLength(9);
    expect(within(results).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a failure state when the request fails', async () => {
    mockedFetchAdminOnboardings.mockRejectedValueOnce(new ApiError('Failed to fetch'));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load onboardings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
    expect(screen.getAllByRole('columnheader')).toHaveLength(9);
  });

  it('shows no access for a 403 and offers no retry', async () => {
    mockedFetchAdminOnboardings.mockRejectedValueOnce(new ApiError('Forbidden.', { status: 403 }));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('No access to onboardings');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('refetches the applied query when Retry is activated on a failure', async () => {
    const user = userEvent.setup();
    mockedFetchAdminOnboardings.mockRejectedValueOnce(new ApiError('Failed to fetch'));
    renderPage();
    await screen.findByRole('alert');

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(RECORD_ONE.onboardingId)).toBeInTheDocument();
    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
  });

  it('offers Reset filters on a no-match state and resets through it', async () => {
    const user = userEvent.setup();
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([]));
    renderPage(undefined, '/onboardings?workflowId=kyc-basic');
    const results = screen.getByRole('region', { name: 'Onboardings results' });
    expect(
      await within(results).findByText('No onboardings match the current filters'),
    ).toBeVisible();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(within(results).getByRole('button', { name: 'Reset filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(2, DEFAULT_REQUEST);
    });
    expect(await screen.findByText(RECORD_ONE.onboardingId)).toBeInTheDocument();
  });

  it('keeps edits as draft only and does not fetch until Apply filters is submitted', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    await pickWorkflow(user, 'KYC Advanced');

    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 2 of 2 onboardings (page 1 of 1).',
    );

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ workflowId: 'kyc-advanced' }),
    );
    expect(await screen.findByText('No onboardings match the current filters')).toBeInTheDocument();
  });

  it('does not submit an invalid pending connector and hides the rows behind the refusal message', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    const connectorInput = screen.getByLabelText('Pending connector');
    await user.type(connectorInput, 'Bad Id');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    expect(connectorInput).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText(PENDING_CONNECTOR_ERROR_MESSAGE, {
        selector: '#onboarding-filters-error',
      }),
    ).toBeVisible();
    const results = screen.getByRole('region', { name: 'Onboardings results' });
    expect(within(results).getByRole('status')).toHaveTextContent(
      'Correct the refused filter to see results',
    );
    expect(within(results).getByRole('status')).toHaveTextContent(PENDING_CONNECTOR_ERROR_MESSAGE);
    expect(screen.queryByText(RECORD_ONE.onboardingId)).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Onboarding pages' })).not.toBeInTheDocument();
  });

  it('trims submitted values before applying and requesting filters', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await user.type(screen.getByLabelText('Current step'), '  collect-documents  ');
    await user.type(screen.getByLabelText('Onboarding ID'), `  ${RECORD_ONE.onboardingId}  `);
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({
        currentStep: 'collect-documents',
        onboardingId: RECORD_ONE.onboardingId,
      }),
    );
  });

  it('shows a version-only URL as v<n> and lets Any version clear it', async () => {
    const user = userEvent.setup();
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, '/onboardings?workflowVersion=7');

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toHaveTextContent('v7');
    });
    await pickVersion(user, 'Any version');

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(2, defaultQueryFilters());
    expect(screen.getByLabelText('Workflow version')).toBeDisabled();
  });

  it('lets a URL version be cleared when its versions fail to load', async () => {
    const user = userEvent.setup();
    mockedFetchVersions.mockRejectedValue(new Error('versions failed'));
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, '/onboardings?workflowId=kyc-basic&workflowVersion=2');

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toHaveTextContent('v2');
    });
    await pickVersion(user, 'Versions unavailable');

    expect(screen.getByLabelText('Workflow version')).toHaveTextContent('Versions unavailable');
    expect(screen.getByLabelText('Workflow version')).toBeDisabled();
  });

  it('refetches the same applied key once on resubmission without showing stale rows while pending', async () => {
    const user = userEvent.setup();
    const initialRequest = deferred<Awaited<ReturnType<typeof fetchAdminOnboardings>>>();
    const resubmissionRequest = deferred<Awaited<ReturnType<typeof fetchAdminOnboardings>>>();

    mockedFetchAdminOnboardings.mockReturnValueOnce(initialRequest.promise);
    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading onboardings…');

    initialRequest.resolve(page([RECORD_ONE]));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Showing 1 of 1 onboardings (page 1 of 1).',
      );
    });

    await pickWorkflow(user, 'KYC Basic');
    mockedFetchAdminOnboardings.mockReturnValueOnce(resubmissionRequest.promise);
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    expect(screen.getByRole('status')).toHaveTextContent('Loading onboardings…');
    expect(screen.queryByText(RECORD_ONE.onboardingId)).not.toBeInTheDocument();

    resubmissionRequest.resolve(page([RECORD_ONE]));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Showing 1 of 1 onboardings (page 1 of 1).',
      );
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ workflowId: 'kyc-basic' }),
    );
  });

  it('shows the fetch error state when the request for a newly applied criterion rejects', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await pickWorkflow(user, 'KYC Basic');
    mockedFetchAdminOnboardings.mockRejectedValueOnce(
      new ApiError('Request failed with status 400.', { status: 400 }),
    );
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load onboardings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed with status 400.');
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ workflowId: 'kyc-basic' }),
    );
    expect(screen.getAllByRole('columnheader')).toHaveLength(9);
  });

  it('repeats the applied query when Reload is activated after errors and payload failures', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);
    await pickWorkflow(user, 'KYC Basic');

    mockedFetchAdminOnboardings.mockRejectedValueOnce(
      new ApiError('Request failed with status 500.', { status: 500 }),
    );
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Unable to load onboardings');
      expect(screen.getByRole('alert')).toHaveTextContent('Request failed with status 500.');
    });

    mockedFetchAdminOnboardings.mockRejectedValueOnce(new ApiError('Failed to fetch'));
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Unable to load onboardings');
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch');
    });

    mockedFetchAdminOnboardings.mockRejectedValueOnce(
      new ApiError('Response payload is not an array.', { kind: 'invalid-payload' }),
    );
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Unable to load onboardings');
      expect(screen.getByRole('alert')).toHaveTextContent('Response payload is not an array.');
    });

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE, RECORD_TWO]));
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(5);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      3,
      defaultQueryFilters({ workflowId: 'kyc-basic' }),
    );
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      4,
      defaultQueryFilters({ workflowId: 'kyc-basic' }),
    );
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      5,
      defaultQueryFilters({ workflowId: 'kyc-basic' }),
    );
  });

  it('clears draft and applied filters via Reset filters and fetches unfiltered exactly once', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    const workflowIdInput = screen.getByLabelText('Workflow');
    await pickWorkflow(user, 'KYC Basic');
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE, RECORD_TWO]));
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(3);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(3, DEFAULT_REQUEST);
    expect(workflowIdInput).toHaveValue('');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 2 of 2 onboardings (page 1 of 1).',
    );
  });

  it('renders the pager inert when the endpoint reports a single page', async () => {
    await renderReady([RECORD_ONE]);

    expect(screen.getByRole('navigation', { name: 'Onboarding pages' })).toHaveTextContent('of 1');
    expect(screen.getByLabelText('Page')).toHaveValue('1');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('hides the pager when nothing matched, since there is no page to step to', async () => {
    await renderReady([]);

    expect(screen.queryByRole('navigation', { name: 'Onboarding pages' })).not.toBeInTheDocument();
  });

  it('steps to the next page through the pager and reports the new window', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

    const pager = screen.getByRole('navigation', { name: 'Onboarding pages' });
    expect(pager).toHaveTextContent('of 3');
    expect(screen.getByLabelText('Page')).toHaveValue('1');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(
      page([RECORD_TWO], { page: 2, total: 41, totalPages: 3 }),
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(2, defaultQueryFilters({}, 2));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Showing 1 of 41 onboardings (page 2 of 3).',
      );
    });
    expect(screen.getByLabelText('Page')).toHaveValue('2');
  });

  it('jumps straight to the page the operator names, keeping the applied criteria', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

    mockedFetchAdminOnboardings.mockResolvedValueOnce(
      page([RECORD_TWO], { page: 3, total: 41, totalPages: 3 }),
    );
    const pageInput = screen.getByLabelText('Page');
    await user.clear(pageInput);
    await user.type(pageInput, '3{Enter}');

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(2, defaultQueryFilters({}, 3));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        'Showing 1 of 41 onboardings (page 3 of 3).',
      );
    });
  });

  it('lands on the last page when the operator names one past the end', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

    mockedFetchAdminOnboardings.mockResolvedValueOnce(
      page([RECORD_TWO], { page: 3, total: 41, totalPages: 3 }),
    );
    const pageInput = screen.getByLabelText('Page');
    await user.clear(pageInput);
    await user.type(pageInput, '99{Enter}');

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(2, defaultQueryFilters({}, 3));
  });

  it('does not request anything for a typed page that names none, and restores the current one', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

    const pageInput = screen.getByLabelText('Page');
    await user.clear(pageInput);
    await user.type(pageInput, 'abc{Enter}');

    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    expect(pageInput).toHaveValue('1');
  });

  it('disables Next on the last page so the operator cannot step past the end', async () => {
    await renderReady([RECORD_ONE], { page: 3, total: 41, totalPages: 3 });

    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  });

  it('requests the selected page size and returns to the first page', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

    mockedFetchAdminOnboardings.mockResolvedValueOnce(
      page([RECORD_ONE], { page: 2, total: 41, totalPages: 3 }),
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });

    await user.click(screen.getByLabelText('Per page'));
    await user.click(await screen.findByRole('option', { name: '50' }));
    mockedFetchAdminOnboardings.mockResolvedValueOnce(
      page([RECORD_ONE], { limit: 50, total: 41, totalPages: 1 }),
    );
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(3);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      3,
      defaultQueryFilters({ limit: 50 }),
    );
  });

  it('commits status in the URL and refetches when a status tab is activated', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_TWO]));
    await user.click(screen.getByRole('link', { name: /^Approved\b/ }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ status: 'approved' }),
    );
    expect(screen.getByRole('link', { name: /^Approved\b/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('keeps the status tab applied when a panel filter is applied after it', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_TWO]));
    await user.click(screen.getByRole('link', { name: /^Approved\b/ }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });

    // The operator's natural order: pick the tab, then narrow inside it. The status must survive
    // the Apply rather than being overwritten by the draft seeded at mount.
    await pickWorkflow(user, 'KYC Basic');
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_TWO]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(3);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      3,
      defaultQueryFilters({ status: 'approved', workflowId: 'kyc-basic' }),
    );
    expect(screen.getByRole('link', { name: /^Approved\b/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('counts the committed status toward the active criteria chip', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    expect(screen.queryByText('1 active')).not.toBeInTheDocument();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_TWO]));
    await user.click(screen.getByRole('link', { name: /^Approved\b/ }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('1 active')).toBeInTheDocument();
  });

  // The chip and the note describe the URL, which a draft has not reached yet: counting the grid
  // as typed would promise a shareable link that reproduces a list nobody is looking at.
  it('leaves the chip and the shareable-link note off until a drafted criterion is applied', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    await pickWorkflow(user, 'KYC Basic');

    expect(screen.queryByText('1 active')).not.toBeInTheDocument();
    expect(screen.queryByText('Saved as a shareable link')).not.toBeInTheDocument();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });

    expect(screen.getByText('1 active')).toBeInTheDocument();
    expect(screen.getByText('Saved as a shareable link')).toBeInTheDocument();
  });

  // Reset clears the URL, so the note has to go with it rather than lingering on the last count.
  it('drops the chip and the note when the committed criteria are reset', async () => {
    const user = userEvent.setup();
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, '/onboardings?workflowId=kyc-basic');
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText('1 active')).toBeInTheDocument();
    expect(screen.getByText('Saved as a shareable link')).toBeInTheDocument();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE, RECORD_TWO]));
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });

    expect(screen.queryByText('1 active')).not.toBeInTheDocument();
    expect(screen.queryByText('Saved as a shareable link')).not.toBeInTheDocument();
  });

  it('commits onboardingId through the same applied-filters path when Apply filters is submitted', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    await user.type(screen.getByLabelText('Onboarding ID'), RECORD_ONE.onboardingId);
    expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ onboardingId: RECORD_ONE.onboardingId }),
    );
  });

  it('clears the drafted onboardingId along with the applied filters via Reset filters', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE, RECORD_TWO]);

    const onboardingIdInput = screen.getByLabelText('Onboarding ID');
    await user.type(onboardingIdInput, RECORD_ONE.onboardingId);
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(onboardingIdInput).toHaveValue(RECORD_ONE.onboardingId);

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE, RECORD_TWO]));
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(3);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(3, DEFAULT_REQUEST);
    expect(onboardingIdInput).toHaveValue('');
  });

  it('fills the Onboarding ID field from a URL-seeded criterion on load', async () => {
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, `/onboardings?onboardingId=${RECORD_ONE.onboardingId}`);

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(1);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      1,
      defaultQueryFilters({ onboardingId: RECORD_ONE.onboardingId }),
    );
    expect(screen.getByLabelText('Onboarding ID')).toHaveValue(RECORD_ONE.onboardingId);
  });

  it('exposes accessible form, live region, and table semantics', async () => {
    await renderReady([RECORD_ONE]);

    expect(screen.getByRole('form', { name: 'Filter onboardings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Onboardings results' })).toBeInTheDocument();
  });

  it('adds the picked version to the request when Apply filters is submitted', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await pickWorkflow(user, 'KYC Basic');
    await pickVersion(user, 'v1 — retired');
    expect(screen.queryByRole('option', { name: /v3/ })).not.toBeInTheDocument();

    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(mockedFetchAdminOnboardings).toHaveBeenCalledTimes(2);
    });
    expect(mockedFetchAdminOnboardings).toHaveBeenNthCalledWith(
      2,
      defaultQueryFilters({ workflowId: 'kyc-basic', workflowVersion: '1' }),
    );
  });

  it('disables Workflow version until a workflow is picked', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    expect(screen.getByLabelText('Workflow version')).toBeDisabled();
    expect(mockedFetchVersions).not.toHaveBeenCalled();

    await pickWorkflow(user, 'KYC Basic');

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toBeEnabled();
    });
  });

  it('clears the drafted version when the workflow changes', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await pickWorkflow(user, 'KYC Basic');
    await pickVersion(user, 'v2 — published');
    expect(screen.getByLabelText('Workflow version')).toHaveTextContent('v2 — published');

    await pickWorkflow(user, 'KYC Advanced');

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toHaveTextContent('Any version');
    });
  });

  it('keeps the drafted version when the same workflow is picked again', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await pickWorkflow(user, 'KYC Basic');
    await pickVersion(user, 'v2 — published');
    await pickWorkflow(user, 'KYC Basic');

    expect(screen.getByLabelText('Workflow version')).toHaveTextContent('v2 — published');
  });

  it('clears the workflow and its version when the combobox is cleared', async () => {
    const user = userEvent.setup();
    await renderReady([RECORD_ONE]);

    await pickWorkflow(user, 'KYC Basic');
    await pickVersion(user, 'v2 — published');
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toBeDisabled();
    });
    expect(screen.getByLabelText('Workflow version')).toHaveTextContent('Any version');
  });

  it('shows the workflow and version a URL carries in the pickers', async () => {
    mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE]));
    renderPage(undefined, '/onboardings?workflowId=kyc-basic&workflowVersion=2');

    await waitFor(() => {
      expect(screen.getByLabelText('Workflow')).toHaveValue('KYC Basic');
    });
    await waitFor(() => {
      expect(screen.getByLabelText('Workflow version')).toHaveTextContent('v2 — published');
    });
  });

  describe('Export CSV', () => {
    it('is hidden while the list loads', () => {
      const { promise } = deferred<Awaited<ReturnType<typeof fetchAdminOnboardings>>>();
      mockedFetchAdminOnboardings.mockReturnValueOnce(promise);

      renderPage();

      expect(screen.queryByRole('button', { name: /^Export/ })).not.toBeInTheDocument();
    });

    it('is hidden without onboarding:export, and shown with it', async () => {
      mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE], { total: 41 }));
      renderPage(undefined, '/onboardings', ['onboarding:read']);

      await screen.findByRole('table');
      expect(screen.queryByRole('button', { name: /^Export/ })).not.toBeInTheDocument();

      cleanup();
      mockedFetchAdminOnboardings.mockResolvedValueOnce(page([RECORD_ONE], { total: 41 }));
      renderPage(undefined, '/onboardings', ['onboarding:read', 'onboarding:export']);

      expect(await screen.findByRole('button', { name: 'Export 41 as CSV' })).toBeInTheDocument();
    });

    it('names the row count the list reports for the committed criteria', async () => {
      await renderReady([RECORD_ONE], { total: 41, totalPages: 3 });

      expect(await screen.findByRole('button', { name: 'Export 41 as CSV' })).toBeEnabled();
    });

    it('is hidden when the list fails to load', async () => {
      mockedFetchAdminOnboardings.mockRejectedValueOnce(new ApiError('Failed to fetch'));
      renderPage();

      await screen.findByRole('alert');
      expect(screen.queryByRole('button', { name: /^Export/ })).not.toBeInTheDocument();
    });

    it('is disabled when no onboardings match', async () => {
      await renderReady([]);

      expect(await screen.findByRole('button', { name: 'Export 0 as CSV' })).toBeDisabled();
    });

    it('exports the committed criteria, not the draft, and never passes page or limit', async () => {
      const user = userEvent.setup();
      mockedFetchAdminOnboardings.mockResolvedValue(page([RECORD_ONE]));
      mockedFetchCsv.mockResolvedValueOnce(new Blob(['id']));
      renderPage(undefined, '/onboardings?workflowId=kyc-basic&page=2');
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent('Showing 1 of 1');
      });

      await user.type(screen.getByLabelText('Onboarding ID'), 'drafted-only');
      await user.click(screen.getByRole('button', { name: 'Export 1 as CSV' }));

      await waitFor(() => {
        expect(mockedDownloadFile).toHaveBeenCalledTimes(1);
      });
      expect(mockedFetchCsv).toHaveBeenCalledTimes(1);
      expect(mockedFetchCsv.mock.calls[0]?.[0]).toEqual({
        status: null,
        workflowId: 'kyc-basic',
        workflowVersion: null,
        currentStep: null,
        onboardingId: null,
        parked: null,
        pendingConnectorId: null,
        parkedBefore: null,
      });
      expect(mockedDownloadFile.mock.calls[0]?.[1]).toMatch(
        /^onboardings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}\.csv$/,
      );
    });

    it('is disabled and relabelled while the export is pending', async () => {
      const user = userEvent.setup();
      const pending = deferred<Blob>();
      mockedFetchCsv.mockReturnValueOnce(pending.promise);
      await renderReady([RECORD_ONE]);

      await user.click(screen.getByRole('button', { name: 'Export 1 as CSV' }));

      expect(await screen.findByRole('button', { name: 'Exporting…' })).toBeDisabled();
      pending.resolve(new Blob(['id']));
      expect(await screen.findByRole('button', { name: 'Export 1 as CSV' })).toBeEnabled();
    });

    it('is disabled while the pending connector draft is invalid', async () => {
      const user = userEvent.setup();
      await renderReady([RECORD_ONE]);

      await user.type(screen.getByLabelText('Pending connector'), 'Bad Id');
      await user.click(screen.getByRole('button', { name: 'Apply filters' }));

      expect(screen.getByRole('button', { name: 'Export 1 as CSV' })).toBeDisabled();
    });

    it('raises an error toast when the export rejects and saves nothing', async () => {
      const user = userEvent.setup();
      mockedFetchCsv.mockRejectedValueOnce(
        new AdminOnboardingsExportError('Request failed with status 500.', 500),
      );
      await renderReady([RECORD_ONE]);

      await user.click(screen.getByRole('button', { name: 'Export 1 as CSV' }));

      await waitFor(() => {
        expect(mockedShowErrorToast).toHaveBeenCalledWith(
          'Export failed',
          'Request failed with status 500.',
        );
      });
      expect(mockedDownloadFile).not.toHaveBeenCalled();
    });
  });
});
