import type { FormEvent, ReactElement } from 'react';
import { FilterPanel } from '@/components/ui/filters/FilterPanel/FilterPanel';
import { TextFilterField } from '@/components/ui/filters/TextFilterField/TextFilterField';
import {
  CUSTOMER_SEARCH_MAX_LENGTH,
  type AdminCustomerFilters,
} from '../utils/filter-admin-customers';

export interface CustomerFiltersProps {
  filters: AdminCustomerFilters;
  /** Count of the committed criteria - never the draft. See `FilterPanel`. */
  appliedCount: number;
  disabled: boolean;
  onFilterChange: <K extends keyof AdminCustomerFilters>(
    key: K,
    value: AdminCustomerFilters[K],
  ) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onReload: () => void;
}

/** The customer ID or external ID search, rendered in the shared filter panel. */
export function CustomerFilters({
  filters,
  appliedCount,
  disabled,
  onFilterChange,
  onSubmit,
  onReset,
  onReload,
}: CustomerFiltersProps): ReactElement {
  return (
    <FilterPanel
      label="Filter customers"
      appliedCount={appliedCount}
      disabled={disabled}
      onSubmit={onSubmit}
      onReset={onReset}
      onReload={onReload}
    >
      <TextFilterField
        id="customer-search-filter"
        name="search"
        label="Customer ID or external ID"
        maxLength={CUSTOMER_SEARCH_MAX_LENGTH}
        disabled={disabled}
        value={filters.search}
        onChange={(value: string) => onFilterChange('search', value)}
      />
    </FilterPanel>
  );
}
