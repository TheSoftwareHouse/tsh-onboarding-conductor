import { describe, expect, it } from 'vitest';
import { describeRange, resolvePageJump } from './pagination';

describe('resolvePageJump', () => {
  it('resolves a page inside the reported window as typed', () => {
    expect(resolvePageJump('2', 3)).toBe(2);
  });

  it('ignores the padding a typed value may carry', () => {
    expect(resolvePageJump('  2  ', 3)).toBe(2);
  });

  it('lands on the last page for a number past the end', () => {
    expect(resolvePageJump('99', 3)).toBe(3);
  });

  it('lands on the first page for a number below it', () => {
    expect(resolvePageJump('0', 3)).toBe(1);
  });

  it('leaves the pager alone for a value that names no page', () => {
    expect(resolvePageJump('', 3)).toBeNull();
    expect(resolvePageJump('abc', 3)).toBeNull();
    expect(resolvePageJump('1.5', 3)).toBeNull();
    expect(resolvePageJump('-2', 3)).toBeNull();
  });

  it('still offers a first page for a window the endpoint reported as empty', () => {
    expect(resolvePageJump('1', 0)).toBe(1);
  });
});

describe('describeRange', () => {
  it('describes a full page inside the window', () => {
    expect(describeRange({ page: 2, limit: 20, total: 45 }, 'agreements')).toBe(
      'Showing 21–40 of 45 agreements.',
    );
  });

  it('ends a short last page at the total', () => {
    expect(describeRange({ page: 3, limit: 20, total: 45 }, 'agreements')).toBe(
      'Showing 41–45 of 45 agreements.',
    );
  });
});
