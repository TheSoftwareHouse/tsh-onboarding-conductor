import type { FormEvent, ReactElement } from 'react';
import { FilterPanel } from '@/components/ui/filters/FilterPanel/FilterPanel';
import { TextFilterField } from '@/components/ui/filters/TextFilterField/TextFilterField';
import {
  SelectFilterField,
  toFilterOptions,
} from '@/components/ui/filters/SelectFilterField/SelectFilterField';
import type { AgreementType } from '@/api/agreements/agreement-families';
import {
  AGREEMENT_SEARCH_MAX_LENGTH,
  describeAgreementType,
  listAgreementTypes,
  type AgreementFilters as AgreementFilterValues,
} from '../utils/filter-agreements';

export interface AgreementFiltersProps {
  filters: AgreementFilterValues;
  /** Count of the committed criteria - never the draft. See `FilterPanel`. */
  appliedCount: number;
  disabled: boolean;
  onFilterChange: <K extends keyof AgreementFilterValues>(
    key: K,
    value: AgreementFilterValues[K],
  ) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  onReload: () => void;
}

/** Search and Type, rendered in the shared filter panel. */
export function AgreementFilters({
  filters,
  appliedCount,
  disabled,
  onFilterChange,
  onSubmit,
  onReset,
  onReload,
}: AgreementFiltersProps): ReactElement {
  return (
    <FilterPanel
      label="Filter agreements"
      appliedCount={appliedCount}
      disabled={disabled}
      onSubmit={onSubmit}
      onReset={onReset}
      onReload={onReload}
    >
      <TextFilterField
        id="agreement-search-filter"
        name="search"
        label="Search"
        placeholder="Search by key"
        maxLength={AGREEMENT_SEARCH_MAX_LENGTH}
        disabled={disabled}
        value={filters.search}
        onChange={(value: string) => onFilterChange('search', value)}
      />
      <SelectFilterField
        id="agreement-type-filter"
        name="type"
        label="Type"
        anyOptionLabel="All"
        disabled={disabled}
        value={filters.type}
        options={toFilterOptions(listAgreementTypes(), describeAgreementType)}
        onChange={(value: string) => onFilterChange('type', value as '' | AgreementType)}
      />
    </FilterPanel>
  );
}
