/**
 * Parses an operator-supplied endpoint: absolute http(s), no credentials, no fragment; https only
 * in production. Returns `undefined` for anything else — the caller decides what to throw.
 */
export function parseHttpUrl(value: string, isProduction: boolean): URL | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const allowedProtocols = isProduction ? ['https:'] : ['http:', 'https:'];

  if (
    !allowedProtocols.includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    return undefined;
  }

  return url;
}
