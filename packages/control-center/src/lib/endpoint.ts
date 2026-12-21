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

/** What stops this text from being an inspector endpoint, as a sentence for the form. */
export function endpointProblem(url: string): string | undefined {
  if (!/^wss?:\/\//i.test(url)) return 'Start the URL with ws:// or wss://.'
  const parsed = parseEndpoint(url)
  if (!parsed) return 'Add a valid host, like ws://localhost:3000.'
  if (parsed.username || parsed.password || parsed.searchParams.has('password'))
    return 'Take the username and password out of the URL and use the fields below.'
  return undefined
}

export function isSameEndpoint(first: string, second: string): boolean {
  const parsed = parseEndpoint(first)
  return parsed !== null && parsed.href === parseEndpoint(second)?.href
}
