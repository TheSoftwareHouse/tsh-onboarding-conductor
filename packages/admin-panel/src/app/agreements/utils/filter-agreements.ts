import { countActiveFilters } from '@/lib/count-active-filters';
import { AGREEMENT_TYPES, type AgreementType } from '@/api/agreements/agreement-families';
import { AGREEMENT_TYPE_LABELS } from '../constants/agreement-types';
import type { AgreementsSearchValues } from './agreements-search-params';

/** Rows requested per page; the design draws no page-size control, so this never varies. */
export const AGREEMENTS_PAGE_SIZE = 20;

/** Longest search the endpoint accepts, mirroring its `MaxLength(100)`. */
export const AGREEMENT_SEARCH_MAX_LENGTH = 100;

/** Raw, uncommitted filter control values as entered by the operator. */
export interface AgreementFilters {
  search: string;
  /** Empty string means "All" (the criterion is disabled). */
  type: '' | AgreementType;
}

/** Draft filter control values reset to "no criteria applied". Frozen: every consumer shares it. */
export const DEFAULT_AGREEMENT_FILTERS: AgreementFilters = Object.freeze({
  search: '',
  type: '',
});

/** How many criteria narrow the list, which is the number the filter band reports. */
export function countActiveAgreementFilters(state: AgreementsSearchValues): number {
  return countActiveFilters(state, ['page']);
}

/** Option label for a type value. */
export function describeAgreementType(type: AgreementType): string {
  return AGREEMENT_TYPE_LABELS[type];
}

/** Types an operator can filter by, in the engine's order. */
export function listAgreementTypes(): readonly AgreementType[] {
  return AGREEMENT_TYPES;
}
