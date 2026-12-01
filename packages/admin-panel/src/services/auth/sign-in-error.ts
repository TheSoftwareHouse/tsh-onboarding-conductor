export const NO_ORGANIZATION_ACCESS_CODE = 'NO_ORGANIZATION_ACCESS';

/** The text for a failed sign-in step; a user with no organization is told what to do next. */
export function signInErrorMessage(
  error: { message?: string; code?: string },
  fallback: string,
): string {
  if (error.code === NO_ORGANIZATION_ACCESS_CODE) {
    return 'Your account has no access to any organization. Ask an administrator to invite you.';
  }
  return error.message ?? fallback;
}
