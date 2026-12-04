/** Escapes the wildcards a raw `LIKE`/`ILIKE` pattern would read from the caller's text; pair with `ESCAPE '\'`. */
export function escapeLikeValue(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
