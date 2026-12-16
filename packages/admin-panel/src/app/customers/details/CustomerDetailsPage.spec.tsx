import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAdminCustomer,
  fetchCustomerAgreements,
  fetchCustomerData,
  fetchCustomerOnboardings,
  type AdminCustomerDetail,
  type CustomerAgreement,
  type CustomerData,
  type CustomerOnboarding,
} from '@/api/customers/admin-customer-details';
import { ApiError } from '@/services/api/api-error';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { CustomerDetailsPage } from './CustomerDetailsPage';

vi.mock('@/api/customers/admin-customer-details', () => ({
  fetchAdminCustomer: vi.fn(),
  fetchCustomerOnboardings: vi.fn(),
  fetchCustomerAgreements: vi.fn(),
  fetchCustomerData: vi.fn(),
}));

const detail = vi.mocked(fetchAdminCustomer);
const onboardings = vi.mocked(fetchCustomerOnboardings);
const agreements = vi.mocked(fetchCustomerAgreements);
const data = vi.mocked(fetchCustomerData);

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const ONBOARDING_ID = '22222222-2222-4222-8222-222222222222';

const CUSTOMER: AdminCustomerDetail = {
  id: CUSTOMER_ID,
  externalId: 'ext-1',
  createdAt: '2026-07-01T12:00:00.000Z',
  documentExpiry: null,
};

const ONBOARDING: CustomerOnboarding = {
  id: ONBOARDING_ID,
  workflowKey: 'kyc-basic',
  workflowVersion: 3,
  status: 'approved',
  createdAt: '2026-07-02T12:00:00.000Z',
  completedAt: '2026-07-02T13:00:00.000Z',
};

const AGREEMENT: CustomerAgreement = {
  key: 'terms',
  type: 'terms_of_service',
  version: 2,
  acceptedAt: '2026-07-02T12:30:00.000Z',
  onboardingId: ONBOARDING_ID,
};

const KEPT_DATA = {
  fields: [
    { key: 'phone', label: 'Phone', value: '+48 123 456 789' },
    { key: 'consents', label: 'Consents', value: ['email', 'sms'] },
  ],
  updatedAt: '2026-07-03T08:00:00.000Z',
};

const DATA: CustomerData = {
  customerId: CUSTOMER_ID,
  keptData: null,
  onboardings: [
    {
      onboardingId: ONBOARDING_ID,
      workflowKey: 'kyc-basic',
      workflowVersion: 3,
      createdAt: '2026-07-02T12:00:00.000Z',
      fields: [
        { key: 'fullName', label: 'Full name', value: 'Ada Lovelace' },
        { key: 'address', label: 'Address', value: { city: 'London' } },
        { key: 'tags', label: 'Tags', value: ['a', 'b'] },
      ],
      otherData: { legacyFlag: true },
      localRecordDroppedAt: null,
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
      <QueryClientProvider client={createQueryClient()}>
        <Routes>
          <Route path="/customers/:customerId" element={<CustomerDetailsPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function resolveAll(): void {
  detail.mockResolvedValue(CUSTOMER);
  onboardings.mockResolvedValue([ONBOARDING]);
  agreements.mockResolvedValue([AGREEMENT]);
  data.mockResolvedValue(DATA);
}

beforeEach(() => {
  for (const mock of [detail, onboardings, agreements, data]) {
    mock.mockReset();
  }
});

afterEach(() => {
  cleanup();
});

describe('CustomerDetailsPage', () => {
  it('shows a loading status while the customer loads and fires no section read', () => {
    detail.mockReturnValue(new Promise(() => undefined));

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading customer…');
    expect(onboardings).not.toHaveBeenCalled();
    expect(data).not.toHaveBeenCalled();
  });

  it('shows not found for an unknown customer and reads nothing else', async () => {
    detail.mockRejectedValue(new ApiError('Not found', { status: 404 }));

    renderPage();

    expect(await screen.findByText('Customer not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to customers' })).toHaveAttribute(
      'href',
      '/customers',
    );
    expect(data).not.toHaveBeenCalled();
  });

  it('shows a failure with Retry when the customer cannot load', async () => {
    const user = userEvent.setup();
    detail.mockRejectedValueOnce(new ApiError('Boom', { status: 500 }));
    renderPage();
    expect(await screen.findByText('Unable to load customer')).toBeInTheDocument();

    resolveAll();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Onboardings')).toBeInTheDocument();
  });

  it('shows the header with the ids and "Not known" document expiry', async () => {
    resolveAll();

    renderPage();

    expect(await screen.findByText('ext-1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(CUSTOMER_ID);
    expect(screen.getByText('Document expiry')).toBeInTheDocument();
    expect(screen.getByText('Not known')).toBeInTheDocument();
  });

  it('shows the formatted document expiry date', async () => {
    resolveAll();
    detail.mockResolvedValue({
      ...CUSTOMER,
      documentExpiry: { expiresAt: '2030-05-15', termless: false },
    });

    renderPage();

    expect(await screen.findByText('15 May 2030')).toBeInTheDocument();
  });

  it('shows "No expiry" for a termless document', async () => {
    resolveAll();
    detail.mockResolvedValue({ ...CUSTOMER, documentExpiry: { expiresAt: null, termless: true } });

    renderPage();

    expect(await screen.findByText('No expiry')).toBeInTheDocument();
  });

  it('shows "Not set" when the customer has no external id', async () => {
    resolveAll();
    detail.mockResolvedValue({ ...CUSTOMER, externalId: null });

    renderPage();

    expect(await screen.findByText('Not set')).toBeInTheDocument();
  });

  it('lists onboardings with a link to each onboarding details page', async () => {
    resolveAll();

    renderPage();

    const table = within(
      await screen.findByRole('table', { name: 'Onboardings of this customer' }),
    );
    expect(table.getByRole('link', { name: 'kyc-basic' })).toHaveAttribute(
      'href',
      `/onboardings/${ONBOARDING_ID}`,
    );
    expect(table.getByText('v3')).toBeInTheDocument();
    expect(table.getByText('Approved')).toBeInTheDocument();
  });

  it('lists agreement versions with their own date and a link to the onboarding', async () => {
    resolveAll();

    renderPage();

    const table = within(
      await screen.findByRole('table', { name: 'Agreements accepted by this customer' }),
    );
    expect(table.getByText('terms')).toBeInTheDocument();
    expect(table.getByText('terms_of_service')).toBeInTheDocument();
    expect(table.getByText('v2')).toBeInTheDocument();
    expect(table.getByRole('link', { name: ONBOARDING_ID })).toHaveAttribute(
      'href',
      `/onboardings/${ONBOARDING_ID}`,
    );
  });

  it('shows labelled fields, JSON for objects and arrays, and "Other data" last', async () => {
    resolveAll();

    renderPage();

    expect(await screen.findByText('Full name')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('{"city":"London"}')).toBeInTheDocument();
    expect(screen.getByText('["a","b"]')).toBeInTheDocument();
    expect(screen.getByText('Other data')).toBeInTheDocument();
    expect(screen.getByText('legacyFlag')).toBeInTheDocument();
    expect(screen.getByText('true')).toBeInTheDocument();
    expect(screen.getByText('Viewing this data is recorded in the audit log.')).toBeInTheDocument();
  });

  it('shows the kept data above the collected data, from the one data request', async () => {
    resolveAll();
    data.mockResolvedValue({ ...DATA, keptData: KEPT_DATA });

    renderPage();

    const kept = (await screen.findByText('Kept data')).closest('section') as HTMLElement;
    expect(within(kept).getByText('Phone')).toBeInTheDocument();
    expect(within(kept).getByText('+48 123 456 789')).toBeInTheDocument();
    expect(within(kept).getByText('["email","sms"]')).toBeInTheDocument();
    expect(within(kept).getByText(/^Last updated /)).toBeInTheDocument();
    expect(
      kept.compareDocumentPosition(screen.getByText('Collected data').closest('section')!),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(data).toHaveBeenCalledTimes(1);
  });

  it('hides the kept data section when nothing is kept', async () => {
    resolveAll();

    renderPage();

    await screen.findByText('Full name');
    expect(screen.queryByText('Kept data')).not.toBeInTheDocument();
  });

  it('omits "Other data" when there is none', async () => {
    resolveAll();
    data.mockResolvedValue({
      ...DATA,
      onboardings: [{ ...DATA.onboardings[0], otherData: null }],
    });

    renderPage();

    await screen.findByText('Full name');
    expect(screen.queryByText('Other data')).not.toBeInTheDocument();
  });

  it('shows a note instead of values for an onboarding whose local record was dropped', async () => {
    resolveAll();
    data.mockResolvedValue({
      ...DATA,
      onboardings: [
        {
          ...DATA.onboardings[0],
          fields: [],
          otherData: null,
          localRecordDroppedAt: '2026-07-03T09:00:00.000Z',
        },
      ],
    });

    renderPage();

    expect(
      await screen.findByText(
        "Collected data was sent on to the client's system and is not kept here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('No data collected.')).not.toBeInTheDocument();
    expect(screen.queryByText('Full name')).not.toBeInTheDocument();
    expect(screen.queryByText('Ada Lovelace')).not.toBeInTheDocument();
  });

  it('shows each section empty state', async () => {
    resolveAll();
    onboardings.mockResolvedValue([]);
    agreements.mockResolvedValue([]);
    data.mockResolvedValue({ customerId: CUSTOMER_ID, keptData: null, onboardings: [] });

    renderPage();

    expect(await screen.findByText('No onboardings')).toBeInTheDocument();
    expect(await screen.findByText('No agreements accepted')).toBeInTheDocument();
    expect(await screen.findByText('No collected data')).toBeInTheDocument();
  });

  it('shows each section loading state', async () => {
    detail.mockResolvedValue(CUSTOMER);
    onboardings.mockReturnValue(new Promise(() => undefined));
    agreements.mockReturnValue(new Promise(() => undefined));
    data.mockReturnValue(new Promise(() => undefined));

    renderPage();

    expect(await screen.findByText('Loading onboardings…')).toBeInTheDocument();
    expect(screen.getByText('Loading agreements…')).toBeInTheDocument();
    expect(screen.getByText('Loading collected data…')).toBeInTheDocument();
  });

  it('fails one section without taking the others down, and retries it alone', async () => {
    const user = userEvent.setup();
    resolveAll();
    agreements.mockRejectedValueOnce(new ApiError('Boom', { status: 500 }));

    renderPage();

    expect(await screen.findByText('Unable to load agreements')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('table', { name: /Agreements accepted/ })).toBeInTheDocument();
    expect(data).toHaveBeenCalledTimes(1);
  });

  it('shows one error, and no kept data, when the data request fails', async () => {
    resolveAll();
    data.mockRejectedValue(new ApiError('Boom', { status: 500 }));

    renderPage();

    expect(await screen.findByText('Unable to load collected data')).toBeInTheDocument();
    expect(screen.getAllByText(/Unable to load/)).toHaveLength(1);
    expect(screen.queryByText('Kept data')).not.toBeInTheDocument();
  });

  it('fetches the collected data exactly once per mount', async () => {
    resolveAll();

    renderPage();

    await screen.findByText('Ada Lovelace');
    expect(data).toHaveBeenCalledTimes(1);
  });
});
