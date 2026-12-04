import { createParser, type inferParserType } from 'nuqs';
import { parseAsPageNumber, parseAsTrimmedString, trimmedOrNull } from '@/lib/search-params';
import {
  AGREEMENT_TYPES,
  type AgreementFamilyQueryFilters,
  type AgreementType,
} from '@/api/agreements/agreement-families';
import { AGREEMENTS_PAGE_SIZE, type AgreementFilters } from './filter-agreements';

/** Checked at parse time, so an unknown `?type=` link falls back to `null`. */
const parseAsAgreementType = createParser<AgreementType>({
  parse: (value) => AGREEMENT_TYPES.find((type) => type === value) ?? null,
  serialize: (value) => value,
});

/** One nuqs parser per URL key; see ADR 0018 for the per-key fallback behaviour. */
export const agreementsSearchParams = {
  search: parseAsTrimmedString,
  type: parseAsAgreementType,
  page: parseAsPageNumber,
};

/** State `useQueryStates(agreementsSearchParams, ...)` reads and writes. */
export type AgreementsSearchValues = inferParserType<typeof agreementsSearchParams>;

/** Filters as the URL states them, owning the `?? ''` the panel's controls need. */
export function toAgreementFilters(state: AgreementsSearchValues): AgreementFilters {
  return { search: state.search ?? '', type: state.type ?? '' };
}

/** Shared by the hook's commit path, so a committed URL is always built the same way. */
export function toAgreementsSearchValues(
  filters: AgreementFilters,
  page: number,
): AgreementsSearchValues {
  return { search: trimmedOrNull(filters.search), type: filters.type || null, page };
}

/** The committed set, ready for `agreementQueries.list`: the fixed page size, the rest as the URL states them. */
export function toAgreementQueryFilters(
  state: AgreementsSearchValues,
): AgreementFamilyQueryFilters {
  return { page: state.page, limit: AGREEMENTS_PAGE_SIZE, search: state.search, type: state.type };
}
