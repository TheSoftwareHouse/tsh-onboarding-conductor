import { encodeCsvCell, encodeCsvLine } from './csv.util';

describe('encodeCsvCell', () => {
  it.each(['=SUM(A1)', '+1', '-1', '@cmd', '\tx'])('guards the string %j', (value) => {
    expect(encodeCsvCell(value)).toBe(`'${value}`);
  });

  it('guards before quoting', () => {
    expect(encodeCsvCell('=a,b')).toBe('"\'=a,b"');
    expect(encodeCsvCell('\rx')).toBe('"\'\rx"');
  });

  it('never guards a number, a boolean, a date or an object', () => {
    expect(encodeCsvCell(-5)).toBe('-5');
    expect(encodeCsvCell(true)).toBe('true');
    expect(encodeCsvCell(new Date('2026-01-02T03:04:05.678Z'))).toBe('2026-01-02T03:04:05.678Z');
    expect(encodeCsvCell({ k: '=x' })).toBe('"{""k"":""=x""}"');
  });

  it('writes null and undefined as an empty cell', () => {
    expect(encodeCsvCell(null)).toBe('');
    expect(encodeCsvCell(undefined)).toBe('');
  });

  it('leaves a leading apostrophe alone by default', () => {
    expect(encodeCsvCell("'t Hart")).toBe("'t Hart");
  });

  it('guards a leading apostrophe when asked, so one strip restores every value', () => {
    const options = { guardLeadingApostrophe: true };

    expect(encodeCsvCell("'t Hart", options)).toBe("''t Hart");
    expect(encodeCsvCell("'=x", options)).toBe("''=x");
    expect(encodeCsvCell('=x', options)).toBe("'=x");
  });
});

describe('encodeCsvLine', () => {
  it('joins encoded cells with commas', () => {
    expect(encodeCsvLine(['a', 'b,c', null, -1])).toBe('a,"b,c",,-1');
  });
});
