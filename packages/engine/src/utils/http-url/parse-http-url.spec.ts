import { parseHttpUrl } from './parse-http-url';

describe('parseHttpUrl', () => {
  it.each(['https://client.example.com/hook', 'http://client.example.com/hook'])(
    'accepts %s outside production',
    (value) => {
      expect(parseHttpUrl(value, false)?.href).toBe(new URL(value).href);
    },
  );

  it('accepts https in production', () => {
    expect(parseHttpUrl('https://client.example.com/hook', true)?.hostname).toBe(
      'client.example.com',
    );
  });

  it('refuses plain http in production', () => {
    expect(parseHttpUrl('http://client.example.com/hook', true)).toBeUndefined();
  });

  it.each([
    ['not a URL', 'not a url'],
    ['a relative URL', '/hook'],
    ['a non-http protocol', 'ftp://client.example.com/hook'],
    ['a username', 'https://user@client.example.com/hook'],
    ['a password', 'https://user:secret@client.example.com/hook'],
    ['a fragment', 'https://client.example.com/hook#fragment'],
  ])('refuses %s', (_name, value) => {
    expect(parseHttpUrl(value, false)).toBeUndefined();
  });
});
