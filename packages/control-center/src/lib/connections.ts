import type { ConnDescriptor, InspectorEnvelope } from '@super-line/core'
import { displayNameOf, type Directory } from './identity'
import { formatList, parseList, type RouteParams, type RouteParamsPatch } from './navigation'
import { FAMILY_LABELS, transportFamily, transportLabel, type TransportFamily } from './transport'

/** Each set is "selected, empty = all". */
export interface ConnectionFilters {
  text: string
  roles: Set<string>
  /** Node ids. */
  nodes: Set<string>
  wires: Set<TransportFamily>
}

const isFamily = (value: string): value is TransportFamily => value in FAMILY_LABELS

export function parseConnectionFilters(params: RouteParams): ConnectionFilters {
  return {
    text: params.text ?? '',
    roles: new Set(parseList(params.roles)),
    nodes: new Set(parseList(params.nodes)),
    wires: new Set(parseList(params.wires).filter(isFamily)),
  }
}

export function connectionFilterParams({ text, roles, nodes, wires }: Partial<ConnectionFilters>): RouteParamsPatch {
  return {
    ...(text === undefined ? {} : { text }),
    ...(roles && { roles: formatList(roles) }),
    ...(nodes && { nodes: formatList(nodes) }),
    ...(wires && { wires: formatList(wires) }),
  }
}

export const connectionFiltersActive = ({ text, roles, nodes, wires }: ConnectionFilters): boolean =>
  text !== '' || roles.size > 0 || nodes.size > 0 || wires.size > 0

export function matchesConnection(
  connection: ConnDescriptor,
  { text, roles, nodes, wires }: ConnectionFilters,
  directory: Directory,
): boolean {
  if (roles.size > 0 && !roles.has(connection.role)) return false
  if (nodes.size > 0 && !nodes.has(connection.nodeId)) return false
  if (wires.size > 0 && !wires.has(transportFamily(connection.transport))) return false
  if (!text) return true
  return [
    displayNameOf(directory, connection.userId),
    connection.userId,
    connection.id,
    connection.role,
    connection.nodeName,
    transportLabel(connection.transport),
    ...connection.rooms,
  ]
    .join('\n')
    .toLowerCase()
    .includes(text.toLowerCase())
}

const SORT_COLUMNS = ['user', 'role', 'node', 'wire', 'connected'] as const
export type ConnectionSortColumn = (typeof SORT_COLUMNS)[number]
export interface ConnectionSort {
  column: ConnectionSortColumn
  direction: 'asc' | 'desc'
}

const NEWEST_FIRST: ConnectionSort = { column: 'connected', direction: 'desc' }

/** `'user'` or `'-user'`; anything else is the newest first. */
export function parseConnectionSort(param: string | undefined): ConnectionSort {
  const column = SORT_COLUMNS.find((candidate) => candidate === param?.replace(/^-/, ''))
  return column ? { column, direction: param!.startsWith('-') ? 'desc' : 'asc' } : NEWEST_FIRST
}

export function formatConnectionSort({ column, direction }: ConnectionSort): string | undefined {
  if (column === NEWEST_FIRST.column && direction === NEWEST_FIRST.direction) return undefined
  return direction === 'desc' ? `-${column}` : column
}

export function nextConnectionSort(sort: ConnectionSort, column: ConnectionSortColumn): ConnectionSort {
  if (sort.column === column) return { column, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
  return column === NEWEST_FIRST.column ? NEWEST_FIRST : { column, direction: 'asc' }
}

export function sortConnections(
  connections: readonly ConnDescriptor[],
  { column, direction }: ConnectionSort,
  directory: Directory,
): ConnDescriptor[] {
  const newestFirst = [...connections].sort(
    (first, second) => second.connectedAt - first.connectedAt || first.id.localeCompare(second.id),
  )
  if (column === 'connected') return direction === 'desc' ? newestFirst : newestFirst.reverse()

  const { compare } = new Intl.Collator(undefined, { numeric: true })
  const textOf = (connection: ConnDescriptor): string | undefined => {
    switch (column) {
      case 'user':
        return displayNameOf(directory, connection.userId) ?? connection.userId
      case 'role':
        return connection.role
      case 'node':
        return connection.nodeName
      case 'wire':
        return transportLabel(connection.transport)
    }
  }
  return newestFirst
    .map((connection) => ({ connection, text: textOf(connection) }))
    .sort((first, second) => {
      if (first.text === undefined || second.text === undefined)
        return Number(first.text === undefined) - Number(second.text === undefined)
      return direction === 'asc' ? compare(first.text, second.text) : compare(second.text, first.text)
    })
    .map(({ connection }) => connection)
}

/** A connection the detail panel follows, also after it is gone. */
export interface TrackedConnection {
  id: string
  /** The last one listed. */
  descriptor?: ConnDescriptor
  /** `at` is when its node reported the disconnect, or else when it was first missing from the list. */
  dropped?: { at: number; reported: boolean }
}

/** Returns `previous` itself when nothing changed. */
export function trackConnection(
  previous: TrackedConnection | null,
  id: string,
  connections: readonly ConnDescriptor[],
  feed: readonly InspectorEnvelope[],
  now: number,
): TrackedConnection {
  const known = previous?.id === id ? previous : null
  const descriptor = connections.find((connection) => connection.id === id)
  if (descriptor) return known && known.descriptor === descriptor && !known.dropped ? known : { id, descriptor }
  if (known?.dropped?.reported) return known

  const report = feed.find(({ event }) => event.type === 'disconnect' && event.connId === id)
  if (report) return { id, descriptor: known?.descriptor, dropped: { at: report.ts, reported: true } }
  if (known?.dropped || (known && !known.descriptor)) return known
  return known ? { ...known, dropped: { at: now, reported: false } } : { id }
}
