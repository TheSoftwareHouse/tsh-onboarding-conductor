import { escapeLikeValue } from './like-pattern';

describe('escapeLikeValue', () => {
  it('escapes %, _ and the backslash itself', () => {
    expect(escapeLikeValue('50%_off\\now')).toBe('50\\%\\_off\\\\now');
  });

  it('leaves text without wildcards unchanged', () => {
    expect(escapeLikeValue('eu-b2c-terms')).toBe('eu-b2c-terms');
  });
});
