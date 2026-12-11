import type { FormEvent, ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgreementFamily } from '@/api/agreements/agreement-families';
import { agreementQueries } from '@/api/agreements/agreement-queries';
import type { AdminPageProps } from '@/lib/admin-page';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Loader } from '@/components/ui/Loader/Loader';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { describeRange } from '@/lib/pagination';
import {
  countActiveAgreementFilters,
  DEFAULT_AGREEMENT_FILTERS,
  type AgreementFilters as AgreementFilterValues,
} from './utils/filter-agreements';
import { useAgreementsFilters } from './hooks/useAgreementsFilters';
import { AgreementFilters } from './components/AgreementFilters';
import { AgreementResults } from './components/AgreementResults/AgreementResults';
import { PublishAgreementDialog } from './components/PublishAgreementDialog/PublishAgreementDialog';

/** Composes the agreements section: its header, filter band, and results table. */
export function AgreementsPage({ eyebrow, title }: AdminPageProps): ReactElement {
  const { filters, appliedFilters, appliedSearchValues, applyFilters, goToPage, resetFilters } =
    useAgreementsFilters();
  // Seeded from the committed filters so a returned-to or shared URL shows them, not blank ones.
  const [draft, setDraft] = useState<AgreementFilterValues>(() => appliedFilters);

  const { data, isPending, isError, error, refetch } = useQuery(agreementQueries.list(filters));

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    applyFilters(draft);
  };

  const handleReset = (): void => {
    setDraft(DEFAULT_AGREEMENT_FILTERS);
    resetFilters();
  };

  const updateFilter = <K extends keyof AgreementFilterValues>(
    key: K,
    value: AgreementFilterValues[K],
  ): void => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const handleReload = (): void => {
    refetch();
  };

  const disabled = isPending;
  const appliedCount = countActiveAgreementFilters(appliedSearchValues);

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
  let visibleRecords: AgreementFamily[] = [];

  if (isPending) {
    state = <Loader label="Loading agreements…" />;
  } else if (isError) {
    state = <LoadFailure error={error} subject="agreements" onRetry={handleReload} />;
  } else if (records.length === 0 || pagination === null) {
    if (pagination !== null && pagination.total > 0) {
      state = <EmptyState kind="noMatch" title="No agreements on this page" />;
    } else if (filters.search !== null) {
      state = (
        <EmptyState
          kind="noMatch"
          title={`No agreements match "${filters.search}"`}
          body="Check the spelling, or reset the filters."
          actions={resetAction}
        />
      );
    } else if (appliedCount > 0) {
      state = (
        <EmptyState
          kind="noMatch"
          title="No agreements match these filters"
          body="Change or reset the filters to see more."
          actions={resetAction}
        />
      );
    } else {
      state = (
        <EmptyState
          title="No agreements yet"
          body="Agreements are listed here once a version is published."
        />
      );
    }
  } else {
    statusMessage = describeRange(pagination, 'agreements');
    visibleRecords = records;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader eyebrow={eyebrow} title={title}>
        <PermissionGate requires="agreement:write" fallback="hidden">
          <PublishAgreementDialog mode="newAgreement" />
        </PermissionGate>
      </PageHeader>
      <AgreementFilters
        filters={draft}
        appliedCount={appliedCount}
        disabled={disabled}
        onFilterChange={updateFilter}
        onSubmit={handleSubmit}
        onReset={handleReset}
        onReload={handleReload}
      />
      <AgreementResults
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
