import type { Highlight } from './topology'

export const VIEWS = [
  'topology',
  'contract',
  'collections',
  'queues',
  'connections',
  'feed',
  'plugins',
  'settings',
  'resources',
] as const
export type View = (typeof VIEWS)[number]

export type RouteParams = Record<string, string>
export type RouteParamsPatch = Record<string, string | undefined>

/** Where the Control Center is. It is written to the location hash, so it must never hold credentials. */
export interface Route {
  view: View
  params: RouteParams
}
export interface RouteTarget {
  view: View
  params?: RouteParamsPatch
}

const isView = (value: string): value is View => (VIEWS as readonly string[]).includes(value)

export function mergeParams(params: RouteParams, patch: RouteParamsPatch): RouteParams {
  const merged: RouteParams = {}
  for (const [name, value] of Object.entries({ ...params, ...patch })) if (value) merged[name] = value
  return merged
}

/** `'#/connections?conn=abc'` → `{ view: 'connections', params: { conn: 'abc' } }`; anything unknown → Topology. */
export function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split(/\?(.*)/s)
  if (!isView(path)) return { view: 'topology', params: {} }
  return { view: path, params: mergeParams({}, Object.fromEntries(new URLSearchParams(query))) }
}

export function formatRoute({ view, params = {} }: RouteTarget): string {
  const query = new URLSearchParams(mergeParams({}, params)).toString()
  return query ? `#/${view}?${query}` : `#/${view}`
}

/** The routes pages use to link to each other. The param names here are the ones the target page reads. */
export const routeTo = {
  connection: (id: string): RouteTarget => ({ view: 'connections', params: { conn: id } }),
  topologyConnection: (id: string): RouteTarget => ({ view: 'topology', params: { conn: id } }),
  topologyNode: (id: string): RouteTarget => ({ view: 'topology', params: { node: id } }),
  feedForConnection: (id: string): RouteTarget => ({ view: 'feed', params: { conn: id } }),
  /** Pass the caller's `role` when it is known; the entry itself may be declared under `shared`. */
  contractEntry: (entry: {
    name: string
    direction?: 'clientToServer' | 'serverToClient'
    role?: string
  }): RouteTarget => ({
    view: 'contract',
    params: { name: entry.name, direction: entry.direction, role: entry.role },
  }),
  collection: (name: string, rowId?: string): RouteTarget => ({
    view: 'collections',
    params: { collection: name, row: rowId },
  }),
  queueJob: (id: string): RouteTarget => ({ view: 'queues', params: { job: id } }),
}

/** A multi-value filter as one param. */
export function formatList(values: Iterable<string>): string | undefined {
  return [...values].map(encodeURIComponent).join(',') || undefined
}

export function parseList(param: string | undefined): string[] {
  if (!param) return []
  return param.split(',').map((value) => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  })
}

const HIGHLIGHT_KINDS: readonly Highlight['kind'][] = ['role', 'transport', 'user', 'room']

export function formatHighlight(highlight: Highlight | null): string | undefined {
  return highlight ? `${highlight.kind}:${highlight.value}` : undefined
}

export function parseHighlight(param: string | undefined): Highlight | null {
  if (!param) return null
  const separator = param.indexOf(':')
  const kind = HIGHLIGHT_KINDS.find((candidate) => candidate === param.slice(0, separator))
  return kind ? { kind, value: param.slice(separator + 1) } : null
}
