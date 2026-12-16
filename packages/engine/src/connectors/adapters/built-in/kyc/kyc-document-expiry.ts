const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A provider's date as `YYYY-MM-DD`, or `undefined` when it is missing, not a string, or not a
 * real calendar date. Never guessed at: an unreadable date means no expiry is known.
 */
export function readIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const match = ISO_DATE.exec(value);

  if (!match) {
    return undefined;
  }

  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const isRealDate =
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day);

  return isRealDate ? value : undefined;
}
