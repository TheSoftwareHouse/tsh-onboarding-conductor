/**
 * RFC 4180 cell encoding shared by every CSV the engine writes. A string cell that a spreadsheet
 * would run as a formula gets one leading `'`; numbers, booleans, dates and objects never do.
 */

const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];
const APOSTROPHE = "'";

export interface CsvCellOptions {
  /**
   * Also prefix a string that already starts with `'`, so every guarded cell gains exactly one
   * `'` and stripping one leading `'` always gives back the original value.
   */
  guardLeadingApostrophe?: boolean;
}

export const encodeCsvCell = (value: unknown, options: CsvCellOptions = {}): string => {
  if (value === null || value === undefined) {
    return '';
  }

  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }

  if (typeof value === 'string' && startsWithGuardedCharacter(text, options)) {
    text = `${APOSTROPHE}${text}`;
  }

  return /["\r\n,]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** One CSV line, without its line end. */
export const encodeCsvLine = (cells: readonly unknown[], options: CsvCellOptions = {}): string =>
  cells.map((cell) => encodeCsvCell(cell, options)).join(',');

const startsWithGuardedCharacter = (text: string, options: CsvCellOptions): boolean =>
  FORMULA_TRIGGERS.some((trigger) => text.startsWith(trigger)) ||
  (options.guardLeadingApostrophe === true && text.startsWith(APOSTROPHE));
