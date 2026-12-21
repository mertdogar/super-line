import { ALL_EVENT_TYPES, TIME_WINDOWS, type FeedFilters } from './events'
import { formatList, parseList, type RouteParams, type RouteParamsPatch } from './navigation'
import type { TransportFamily } from './transport'

const WIRES: readonly TransportFamily[] = ['websocket', 'http', 'libp2p', 'loopback', 'unknown']

const formatRange = (range: [number, number] | null): string | undefined =>
  // enough digits that a slider thumb comes back to the position it was left at
  range ? range.map((value) => Number(value.toPrecision(5))).join('-') : undefined

function parseRange(param: string | undefined): [number, number] | null {
  const match = /^([\d.]+)-([\d.]+)$/.exec(param ?? '')
  const [low, high] = [Number(match?.[1]), Number(match?.[2])]
  return low <= high ? [low, high] : null
}

const formatters: { [Name in keyof FeedFilters]: (value: FeedFilters[Name]) => [param: string, value?: string] } = {
  text: (text) => ['text', text || undefined],
  conn: (conn) => ['conn', conn ?? undefined],
  types: (types) => ['types', formatList(types)],
  nodes: (nodes) => ['nodes', formatList(nodes)],
  wires: (wires) => ['wires', formatList(wires)],
  windowMs: (windowMs) => [
    'window',
    windowMs === null ? undefined : TIME_WINDOWS.find((timeWindow) => timeWindow.ms === windowMs)?.label,
  ],
  latency: (latency) => ['latency', formatRange(latency)],
  size: (size) => ['size', formatRange(size)],
  errorsOnly: (errorsOnly) => ['errors', errorsOnly ? '1' : undefined],
}

/** The route params for the filters in `patch`; a filter that is off maps to `undefined`, which removes it. */
export function filterParams(patch: Partial<FeedFilters>): RouteParamsPatch {
  return Object.fromEntries(
    (Object.keys(patch) as (keyof FeedFilters)[]).map((name) => {
      const format = formatters[name] as (value: unknown) => [string, string?]
      const [param, value] = format(patch[name])
      return [param, value]
    }),
  )
}

export const CLEARED_FILTER_PARAMS: RouteParamsPatch = {
  text: undefined,
  conn: undefined,
  types: undefined,
  nodes: undefined,
  wires: undefined,
  window: undefined,
  latency: undefined,
  size: undefined,
  errors: undefined,
}

export function filtersFromParams(params: RouteParams): FeedFilters {
  return {
    text: params.text ?? '',
    conn: params.conn ?? null,
    types: new Set(parseList(params.types).filter((type) => (ALL_EVENT_TYPES as string[]).includes(type))),
    nodes: new Set(parseList(params.nodes)),
    wires: new Set(WIRES.filter((wire) => parseList(params.wires).includes(wire))),
    windowMs: TIME_WINDOWS.find((timeWindow) => timeWindow.label === params.window)?.ms ?? null,
    latency: parseRange(params.latency),
    size: parseRange(params.size),
    errorsOnly: params.errors === '1',
  }
}
