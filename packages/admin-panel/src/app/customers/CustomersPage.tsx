import type { FormEvent, ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminCustomer } from '@/api/customers/admin-customers';
import { customerQueries } from '@/api/customers/customer-queries';
import type { AdminPageProps } from '@/lib/admin-page';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Loader } from '@/components/ui/Loader/Loader';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import {
  countActiveAdminCustomerFilters,
  DEFAULT_ADMIN_CUSTOMER_FILTERS,
  type AdminCustomerFilters,
} from './utils/filter-admin-customers';
import { useCustomersFilters } from './hooks/useCustomersFilters';
import { CustomerFilters } from './components/CustomerFilters';
import { CustomerResults } from './components/CustomerResults/CustomerResults';

/** Composes the customers section: its header, filter band, and results table. */
export function CustomersPage({ eyebrow, title }: AdminPageProps): ReactElement {
  const { filters, appliedFilters, appliedSearchValues, applyFilters, goToPage, resetFilters } =
    useCustomersFilters();
  // Seeded from the committed filters so a returned-to or shared URL shows them, not blank ones.
  const [draft, setDraft] = useState<AdminCustomerFilters>(() => appliedFilters);

  const { data, isPending, isError, error, refetch } = useQuery(customerQueries.list(filters));

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    applyFilters(draft);
  };

  const handleReset = (): void => {
    setDraft(DEFAULT_ADMIN_CUSTOMER_FILTERS);
    resetFilters();
  };

  const updateFilter = <K extends keyof AdminCustomerFilters>(
    key: K,
    value: AdminCustomerFilters[K],
  ): void => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const handleReload = (): void => {
    refetch();
  };

  const disabled = isPending;
  const appliedCount = countActiveAdminCustomerFilters(appliedSearchValues);

  // `data`/`error` stay optional after destructuring, so every read below falls back explicitly.
  const records = data?.records ?? [];
  const pagination = isPending || isError ? null : (data?.pagination ?? null);

  const resetAction = (
    <Button variant="primary" size="lg" onClick={handleReset}>
      Reset filters
    </Button>
  );

  let state: ReactNode;
  let statusMessage: string | null = null;
  let visibleRecords: AdminCustomer[] = [];

  if (isPending) {
    state = <Loader label="Loading customers…" />;
  } else if (isError) {
    state = <LoadFailure error={error} subject="customers" onRetry={handleReload} />;
  } else if (records.length === 0 || pagination === null) {
    if (pagination !== null && pagination.total > 0) {
      state = <EmptyState kind="noMatch" title="No customers on this page" />;
    } else if (filters.search !== null) {
      state = (
        <EmptyState
          kind="noMatch"
          title={`No customers match "${filters.search}"`}
          body="Check the spelling, or reset the filters."
          actions={resetAction}
        />
      );
    } else {
      state = <EmptyState title="No customers yet" />;
    }
  } else {
    const from = (pagination.page - 1) * pagination.limit + 1;
    const to = Math.min(pagination.page * pagination.limit, pagination.total);
    statusMessage = `Showing ${from}–${to} of ${pagination.total} customers.`;
    visibleRecords = records;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader eyebrow={eyebrow} title={title} />
      <CustomerFilters
        filters={draft}
        appliedCount={appliedCount}
        disabled={disabled}
        onFilterChange={updateFilter}
        onSubmit={handleSubmit}
        onReset={handleReset}
        onReload={handleReload}
      />
      <CustomerResults
        statusMessage={statusMessage}
        state={state}
        visibleRecords={visibleRecords}
        pagination={pagination}
        paginationDisabled={disabled}
        onPageChange={goToPage}
      />
    </div>
  );
}
