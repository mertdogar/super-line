import type { InspectorCredentials } from '@/hooks/use-inspector'
import { displayEndpoint, endpointProblem, isSameEndpoint } from './endpoint'
import { readStored, writeStored } from './storage'

const URL_KEY = 'superline.cc.url'
// Credentials persist under their OWN keys, never folded into a URL: URLs are displayed in Settings, echoed by
// the launcher, listed as recent endpoints and shareable as a ?url= deep link.
const USER_KEY = 'superline.cc.user'
const PASSWORD_KEY = 'superline.cc.password'
const CREDENTIALS_URL_KEY = 'superline.cc.credentials-url'
const RECENT_KEY = 'superline.cc.recent'
const RECENT_LIMIT = 5

export function savedUrl(): string | null {
  return readStored(URL_KEY)
}

/** The endpoint the saved credentials belong to. Older versions always saved them together with the URL. */
function credentialsUrl(): string {
  return readStored(CREDENTIALS_URL_KEY) ?? savedUrl() ?? ''
}

function writeCredentials(url: string, { user, password }: InspectorCredentials): void {
  writeStored(CREDENTIALS_URL_KEY, url)
  writeStored(USER_KEY, user)
  writeStored(PASSWORD_KEY, password)
}

/** The credentials saved for this endpoint; blank when the saved ones belong to another. */
export function savedCredentials(url: string): InspectorCredentials {
  if (!isSameEndpoint(credentialsUrl(), url)) return { user: '', password: '' }
  return { user: readStored(USER_KEY) ?? '', password: readStored(PASSWORD_KEY) ?? '' }
}

export function forgetCredentials(url: string): void {
  if (isSameEndpoint(credentialsUrl(), url)) writeCredentials('', { user: '', password: '' })
}

/** Makes `url` the endpoint to open next time, and saves its credentials only when `remember` is set. */
export function saveConnection(url: string, credentials: InspectorCredentials, remember: boolean): void {
  if (remember && credentials.password) writeCredentials(url, credentials)
  else {
    forgetCredentials(url)
    if (readStored(PASSWORD_KEY)) writeStored(CREDENTIALS_URL_KEY, credentialsUrl())
  }
  writeStored(URL_KEY, url)
}

/** Endpoints that answered before, latest first. */
export function recentEndpoints(): string[] {
  try {
    const stored: unknown = JSON.parse(readStored(RECENT_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored.filter((url): url is string => typeof url === 'string' && endpointProblem(url) === undefined)
      : []
  } catch {
    return []
  }
}

/** Skips a URL with user info, a query or a fragment, any of which can hold a credential. */
export function rememberEndpoint(url: string): void {
  if (endpointProblem(url) !== undefined || !isSameEndpoint(url, displayEndpoint(url))) return
  const others = recentEndpoints().filter((recent) => !isSameEndpoint(recent, url))
  writeStored(RECENT_KEY, JSON.stringify([url, ...others].slice(0, RECENT_LIMIT)))
}
