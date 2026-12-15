import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCustomerData, type CustomerData } from '@/api/customers/admin-customer-details';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { CustomerKeptDataSection } from './CustomerKeptDataSection';

vi.mock('@/api/customers/admin-customer-details', () => ({ fetchCustomerData: vi.fn() }));

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const data = vi.mocked(fetchCustomerData);

const KEPT: CustomerData = {
  customerId: CUSTOMER_ID,
  keptData: {
    fields: [
      { key: 'phone', label: 'Phone', value: '+48 123 456 789' },
      { key: 'address', label: 'Address', value: { city: 'London' } },
    ],
    updatedAt: '2026-07-03T08:00:00.000Z',
  },
  onboardings: [],
};

function renderSection() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <CustomerKeptDataSection customerId={CUSTOMER_ID} />
    </QueryClientProvider>,
  );
}

describe('CustomerKeptDataSection', () => {
  beforeEach(() => {
    data.mockReset();
  });

  afterEach(cleanup);

  it('lists each kept field with its formatted value and when it was last updated', async () => {
    data.mockResolvedValue(KEPT);

    renderSection();

    expect(await screen.findByText('Kept data')).toBeInTheDocument();
    expect(screen.getByText('Phone')).toBeInTheDocument();
    expect(screen.getByText('+48 123 456 789')).toBeInTheDocument();
    expect(screen.getByText('{"city":"London"}')).toBeInTheDocument();
    expect(screen.getByText(/^Last updated /)).toBeInTheDocument();
  });

  it('renders nothing when nothing is kept', async () => {
    data.mockResolvedValue({ ...KEPT, keptData: null });

    const { container } = renderSection();

    await vi.waitFor(() => expect(data).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while loading and when the request fails', async () => {
    data.mockRejectedValue(new Error('Boom'));

    const { container } = renderSection();

    expect(container).toBeEmptyDOMElement();
    await vi.waitFor(() => expect(data).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
