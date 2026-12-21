const INVALID = 'invalid URL'

function parseEndpoint(url: string): URL | null {
  try {
    const parsed = new URL(url)
    return parsed.host ? parsed : null
  } catch {
    return null
  }
}

/** The endpoint's `host:port`, for the header and the document title. */
export function endpointHost(url: string): string {
  return parseEndpoint(url)?.host ?? INVALID
}

/** The endpoint without its user info, query and fragment, any of which can hold a credential. */
export function displayEndpoint(url: string): string {
  const parsed = parseEndpoint(url)
  return parsed ? `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}` : INVALID
}
