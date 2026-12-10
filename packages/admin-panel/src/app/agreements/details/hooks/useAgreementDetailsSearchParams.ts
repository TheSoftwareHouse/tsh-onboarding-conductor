import { useCallback } from 'react';
import { createParser, useQueryStates } from 'nuqs';
import { parseAsPageNumber } from '@/lib/search-params';
import { DEFAULT_PAGE } from '@/lib/pagination';

export const AGREEMENT_VIEWS = ['versions', 'workflows'] as const;

export type AgreementView = (typeof AGREEMENT_VIEWS)[number];

const parseAsAgreementView = createParser<AgreementView>({
  parse: (value) => AGREEMENT_VIEWS.find((view) => view === value) ?? null,
  serialize: (value) => value,
});

const agreementDetailsSearchParams = {
  view: parseAsAgreementView,
  versionsPage: parseAsPageNumber,
  workflowsPage: parseAsPageNumber,
};

export interface UseAgreementDetailsSearchParamsResult {
  view: AgreementView;
  versionsPage: number;
  workflowsPage: number;
  setView: (view: AgreementView) => void;
  setVersionsPage: (page: number) => void;
  setWorkflowsPage: (page: number) => void;
}

/** Owns `?view=` and each tab's page in the URL; `versions` is the tab without a `view`. */
export function useAgreementDetailsSearchParams(): UseAgreementDetailsSearchParamsResult {
  // `shallow: false` is load-bearing: without it `useLocation()` goes stale. See ADR 0018.
  const [{ view, versionsPage, workflowsPage }, setState] = useQueryStates(
    agreementDetailsSearchParams,
    { history: 'replace', shallow: false },
  );

  const setView = useCallback(
    (next: AgreementView): void =>
      void setState({ view: next, versionsPage: DEFAULT_PAGE, workflowsPage: DEFAULT_PAGE }),
    [setState],
  );
  const setVersionsPage = useCallback(
    (next: number): void => void setState({ versionsPage: next }),
    [setState],
  );
  const setWorkflowsPage = useCallback(
    (next: number): void => void setState({ workflowsPage: next }),
    [setState],
  );

  return {
    view: view ?? 'versions',
    versionsPage,
    workflowsPage,
    setView,
    setVersionsPage,
    setWorkflowsPage,
  };
}
