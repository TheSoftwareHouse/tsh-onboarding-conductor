/** Escapes the wildcards a raw `LIKE`/`ILIKE` pattern would otherwise read from the caller's text. */
export const escapeLikeValue = (value: string): string =>
  value.replace(/[\\%_]/g, (char) => `\\${char}`);
