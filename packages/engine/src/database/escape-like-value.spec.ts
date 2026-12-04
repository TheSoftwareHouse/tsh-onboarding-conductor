import { escapeLikeValue } from './escape-like-value';

describe('escapeLikeValue', () => {
  it('escapes %, _ and \\ with a backslash', () => {
    expect(escapeLikeValue('50%_off\\now')).toBe('50\\%\\_off\\\\now');
  });

  it('leaves text without wildcards unchanged', () => {
    expect(escapeLikeValue('crm-1')).toBe('crm-1');
  });
});
