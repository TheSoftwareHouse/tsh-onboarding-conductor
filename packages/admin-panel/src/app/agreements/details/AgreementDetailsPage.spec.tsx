import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import { BrowserRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ApiError } from '@/services/api/api-error';
import {
  fetchAgreementVersions,
  type AgreementVersion,
  type AgreementVersionsPage,
} from '@/api/agreements/agreement-versions';
import {
  fetchAgreementWorkflows,
  type AgreementWorkflow,
  type AgreementWorkflowsPage,
} from '@/api/agreements/agreement-workflows';
import type { EnginePermission } from '@/api/session/session';
import { AccessContext, type Access } from '@/lib/use-access';
import { AgreementDetailsPage } from './AgreementDetailsPage';

vi.mock('@/api/agreements/agreement-versions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/agreements/agreement-versions')>();

  return { ...actual, fetchAgreementVersions: vi.fn() };
});

vi.mock('@/api/agreements/agreement-workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/agreements/agreement-workflows')>();

  return { ...actual, fetchAgreementWorkflows: vi.fn() };
});

const mockedVersions = vi.mocked(fetchAgreementVersions);
const mockedWorkflows = vi.mocked(fetchAgreementWorkflows);

const KEY = 'eu-b2c-terms';

const V3: AgreementVersion = {
  id: '0193f2c4-7a1e-7d40-9b8e-51c2a0e4f6d3',
  key: KEY,
  type: 'terms_and_conditions',
  version: 3,
  publishedAt: '2026-11-12T10:42:00.000Z',
  current: true,
};

const V2: AgreementVersion = {
  ...V3,
  id: '0191b0d2-35c8-7f12-a4e0-6e9d3c7b2a10',
  version: 2,
  publishedAt: '2026-09-02T08:15:00.000Z',
  current: false,
};

const SHARED: AgreementWorkflow = {
  workflowId: 'eu-b2c-individual-kyc-eea',
  name: 'EU B2C individual KYC — EEA',
  revisions: [
    { version: 1, status: 'published', step: 'collect_contact' },
    { version: 2, status: 'published', step: 'collect_contact' },
  ],
};

const RECONSENT: AgreementWorkflow = {
  workflowId: 'eu-b2c-reconsent',
  name: null,
  revisions: [{ version: 1, status: 'draft', step: null }],
};

function versionsPage(records: AgreementVersion[], page = 1, total = records.length) {
  return {
    records,
    pagination: { page, limit: 20, total, totalPages: Math.max(1, Math.ceil(total / 20)) },
  } satisfies AgreementVersionsPage;
}

function workflowsPage(records: AgreementWorkflow[], page = 1, total = records.length) {
  return {
    records,
    pagination: { page, limit: 20, total, totalPages: Math.ceil(total / 20) },
  } satisfies AgreementWorkflowsPage;
}

function accessWith(permissions: readonly EnginePermission[]): Access {
  return {
    can: (permission) => permissions.includes(permission),
    canInOrganization: () => false,
    isSuperadmin: false,
    organizationRole: 'manager',
    platformRole: null,
  };
}

function renderPage(
  path = `/agreements/${KEY}`,
  permissions: readonly EnginePermission[] = ['agreement:read', 'workflow:read'],
): void {
  window.history.replaceState(null, '', path);

  render(
    <BrowserRouter>
      <NuqsAdapter>
        <QueryClientProvider client={createQueryClient()}>
          <AccessContext.Provider value={accessWith(permissions)}>
            <Routes>
              <Route path="/agreements/:agreementKey" element={<AgreementDetailsPage />} />
            </Routes>
          </AccessContext.Provider>
        </QueryClientProvider>
      </NuqsAdapter>
    </BrowserRouter>,
  );
}

beforeEach(() => {
  mockedVersions.mockReset();
  mockedWorkflows.mockReset();
  mockedVersions.mockResolvedValue(versionsPage([V3, V2]));
  mockedWorkflows.mockResolvedValue(workflowsPage([SHARED, RECONSENT]));
});

afterEach(() => {
  cleanup();
});

describe('AgreementDetailsPage', () => {
  it('offers the next version to an operator who may write agreements', async () => {
    renderPage(`/agreements/${KEY}`, ['agreement:read', 'agreement:write', 'workflow:read']);

    expect(await screen.findByRole('button', { name: 'Publish version 4' })).toBeInTheDocument();
  });

  it('hides the publish button without agreement:write', async () => {
    renderPage();

    await screen.findByText('v3 current');
    expect(screen.queryByRole('button', { name: /^Publish version/ })).not.toBeInTheDocument();
  });

  it('shows a loading status while the first page is pending', () => {
    mockedVersions.mockReturnValue(new Promise(() => undefined));

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading agreement…');
    expect(screen.getByRole('heading', { name: KEY })).toBeInTheDocument();
  });

  it('renders the header, the current chip and the meta strip', async () => {
    renderPage();

    expect(await screen.findByText('v3 current')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Agreements' })).toHaveAttribute('href', '/agreements');
    expect(screen.getByText('Terms and conditions')).toBeInTheDocument();
    expect(mockedVersions).toHaveBeenCalledWith(KEY, 1, 20);
  });

  it('lists the versions with the current one marked', async () => {
    renderPage();

    const table = await screen.findByRole('table', { name: `Published versions of ${KEY}` });
    const rows = within(table).getAllByRole('row');

    expect(within(rows[1]).getByText('Current')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Superseded')).toBeInTheDocument();
    expect(within(rows[2]).getByText(V2.id)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1–2 of 2 versions.');
  });

  it('counts the versions at once and the workflows only once their tab opens', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('tab', { name: 'Versions 2' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Workflows' })).toBeInTheDocument();
    expect(mockedWorkflows).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: 'Workflows' }));

    expect(await screen.findByRole('tab', { name: 'Workflows 2' })).toBeInTheDocument();
  });

  it('lists the workflows with versions, the draft tag and steps', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: /Workflows/ }));

    const table = await screen.findByRole('table', { name: `Workflows referencing ${KEY}` });
    const rows = within(table).getAllByRole('row');

    expect(within(rows[1]).getByRole('link', { name: SHARED.workflowId })).toHaveAttribute(
      'href',
      `/workflows/${SHARED.workflowId}`,
    );
    expect(within(rows[1]).getByText('v1, v2')).toBeInTheDocument();
    expect(within(rows[1]).getByText('collect_contact')).toBeInTheDocument();
    expect(within(rows[1]).queryByText('draft')).not.toBeInTheDocument();
    expect(within(rows[2]).getByText('draft')).toBeInTheDocument();
    expect(within(rows[2]).getByText('—')).toBeInTheDocument();
    expect(mockedWorkflows).toHaveBeenCalledWith(KEY, 1, 20);
  });

  it('hides the Workflows tab from an operator without workflow:read', async () => {
    renderPage(`/agreements/${KEY}?view=workflows`, ['agreement:read']);

    expect(await screen.findByRole('tab', { name: 'Versions 2' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.queryByRole('tab', { name: /Workflows/ })).not.toBeInTheDocument();
    expect(mockedWorkflows).not.toHaveBeenCalled();
  });

  it('opens the workflows tab from the URL and pages it', async () => {
    mockedWorkflows.mockResolvedValue(workflowsPage([SHARED], 1, 25));
    const user = userEvent.setup();
    renderPage(`/agreements/${KEY}?view=workflows`);

    expect(await screen.findByText('Showing 1–20 of 25 workflows.')).toBeInTheDocument();

    mockedWorkflows.mockResolvedValue(workflowsPage([RECONSENT], 2, 25));
    await user.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => {
      expect(mockedWorkflows).toHaveBeenCalledWith(KEY, 2, 20);
    });
  });

  it('says so when no workflow requires the agreement', async () => {
    mockedWorkflows.mockResolvedValue(workflowsPage([], 1, 0));
    renderPage(`/agreements/${KEY}?view=workflows`);

    expect(await screen.findByText(`No workflow requires ${KEY} yet.`)).toBeInTheDocument();
  });

  it('shows a not-found state with a way back for an unknown key', async () => {
    mockedVersions.mockRejectedValue(new ApiError('AGREEMENT_FAMILY_NOT_FOUND', { status: 404 }));
    renderPage();

    expect(await screen.findByText('Agreement not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to agreements' })).toHaveAttribute(
      'href',
      '/agreements',
    );
  });

  it('links back to the list with its filters but not the details params', async () => {
    renderPage(`/agreements/${KEY}?search=x&type=privacy_notice&view=workflows`);

    expect(await screen.findByText('v3 current')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Agreements' })).toHaveAttribute(
      'href',
      '/agreements?search=x&type=privacy_notice',
    );
  });

  it('offers a retry when the read fails', async () => {
    mockedVersions.mockRejectedValueOnce(new ApiError('boom', { status: 500 }));
    renderPage();

    expect(await screen.findByText('Unable to load agreement')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('v3 current')).toBeInTheDocument();
  });
});
