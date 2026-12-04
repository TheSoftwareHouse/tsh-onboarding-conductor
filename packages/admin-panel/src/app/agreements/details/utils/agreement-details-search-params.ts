const DETAILS_PARAMS = ['view', 'versionsPage', 'workflowsPage'];

/** The list's own search string, with this page's tab and page params stripped, for the back links. */
export function stripAgreementDetailsParams(search: string): string {
  const params = new URLSearchParams(search);
  DETAILS_PARAMS.forEach((name) => params.delete(name));
  const remaining = params.toString();
  return remaining === '' ? '' : `?${remaining}`;
}
