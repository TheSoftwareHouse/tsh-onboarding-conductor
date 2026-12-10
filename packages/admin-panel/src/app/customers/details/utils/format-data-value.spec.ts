import { describe, expect, it } from 'vitest';
import { formatDataValue } from './format-data-value';

describe('formatDataValue', () => {
  it('renders scalars as text', () => {
    expect(formatDataValue('Ada')).toBe('Ada');
    expect(formatDataValue(42)).toBe('42');
    expect(formatDataValue(false)).toBe('false');
  });

  it('renders objects, arrays and null as compact JSON', () => {
    expect(formatDataValue({ a: 1, b: [2] })).toBe('{"a":1,"b":[2]}');
    expect(formatDataValue(['x', 'y'])).toBe('["x","y"]');
    expect(formatDataValue(null)).toBe('null');
  });

  it('renders an undefined value as an empty string', () => {
    expect(formatDataValue(undefined)).toBe('');
  });
});
