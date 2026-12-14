import { readIsoDate } from './kyc-document-expiry';

describe('readIsoDate', () => {
  it('returns a real calendar date as given', () => {
    expect(readIsoDate('2030-02-28')).toBe('2030-02-28');
  });

  it.each([undefined, null, 20300228, '', '2030-2-8', '28/02/2030', '2030-02-30', '2030-13-01'])(
    'returns undefined for %p',
    (value) => {
      expect(readIsoDate(value)).toBeUndefined();
    },
  );
});
