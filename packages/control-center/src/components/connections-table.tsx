import * as React from 'react'
import { X } from 'lucide-react'
import type { ConnDescriptor, NodeStat } from '@super-line/core'
import { formatDuration } from '@/lib/events'
import { formatFullTimestamp, formatTimestamp } from '@/lib/queue'
import {
  connectionFilterParams,
  connectionFiltersActive,
  formatConnectionSort,
  matchesConnection,
  nextConnectionSort,
  parseConnectionFilters,
  parseConnectionSort,
  sortConnections,
  type ConnectionFilters,
  type ConnectionSortColumn,
} from '@/lib/connections'
import { FAMILY_LABELS, transportColor, transportFamily, transportLabel } from '@/lib/transport'
import { displayNameOf, shortId, type Directory } from '@/lib/identity'
import { setRouteParams, useRoute, useTextParam } from '@/hooks/use-navigation'
import { useNow } from '@/hooks/use-now'
import { MultiSelect } from '@/components/multi-select'
import { ColumnHeader, RowButton, rowClick, Table, TableHeader } from '@/components/ui/table'
import { cn, plural } from '@/lib/utils'

/** Memoized, so a click or a keystroke in the filter re-renders only the rows it changes. */
const ConnectionRow = React.memo(function ConnectionRow({
  connection,
  userName,
  now,
  selected,
  onSelect,
}: {
  connection: ConnDescriptor
  userName: string | undefined
  now: number
  selected: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  const { id, userId, role, nodeName, transport, rooms, connectedAt } = connection
  const select = (): void => onSelect(id)
  return (
    <tr
      {...rowClick(select)}
      className={cn('cursor-pointer border-b last:border-0 hover:bg-accent/40', selected && 'bg-accent/60')}
    >
      <td className="px-3 py-1.5">
        <RowButton
          onClick={select}
          aria-pressed={selected}
          aria-label={`${userName ?? (userId ? shortId(userId) : 'No user')}, connection ${shortId(id)}`}
          title={userId}
          className="flex flex-col whitespace-nowrap leading-tight"
        >
          {userName ? <span className="max-w-56 truncate">{userName}</span> : null}
          <span className={cn('text-xs', userId && 'font-mono', (userName || !userId) && 'text-muted-foreground')}>
            {userId ? shortId(userId) : 'no user'}
          </span>
        </RowButton>
      </td>
      <td className="whitespace-nowrap px-3 py-1.5">{role}</td>
      <td className="whitespace-nowrap px-3 py-1.5">{nodeName}</td>
      <td className="whitespace-nowrap px-3 py-1.5">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: transportColor(transport) }} />
          {transportLabel(transport)}
        </span>
      </td>
      <td className="px-3 py-1.5 text-muted-foreground">
        <span className="block max-w-56 truncate" title={rooms.join(', ') || undefined}>
          {rooms.join(', ') || '—'}
        </span>
      </td>
      <td
        className="whitespace-nowrap px-3 py-1.5 text-xs tabular-nums text-muted-foreground"
        title={formatFullTimestamp(connectedAt)}
      >
        {formatTimestamp(connectedAt, now)} · {formatDuration(connectedAt, now)}
      </td>
      <td className="px-3 py-1.5 font-mono text-xs text-muted-foreground" title={id}>
        {shortId(id)}
      </td>
    </tr>
  )
})

const RESET = { text: undefined, roles: undefined, nodes: undefined, wires: undefined }

/** Memoized: the shell re-renders on every inspector event, and there may be hundreds of rows. */
export const ConnectionsTable = React.memo(function ConnectionsTable({
  connections,
  topology,
  directory,
  selectedId,
  onSelect,
}: {
  connections: ConnDescriptor[]
  topology: NodeStat[]
  directory: Directory
  selectedId: string | null
  onSelect: (id: string) => void
}): React.JSX.Element {
  const { params } = useRoute()
  const [text, setText] = useTextParam('text')
  const now = useNow(15_000)
  const filters = React.useMemo(() => ({ ...parseConnectionFilters(params), text }), [params, text])
  const sort = React.useMemo(() => parseConnectionSort(params.sort), [params.sort])
  const shown = React.useMemo(
    () =>
      sortConnections(
        connections.filter((connection) => matchesConnection(connection, filters, directory)),
        sort,
        directory,
      ),
    [connections, filters, sort, directory],
  )

  // a selected value stays listed after its last connection leaves, so it can be unchecked
  const roles = new Set([...connections.map(({ role }) => role), ...filters.roles])
  const wires = new Set([...connections.map(({ transport }) => transportFamily(transport)), ...filters.wires])
  const nodeNames = new Map([
    ...[...filters.nodes].map((id): [string, string] => [id, shortId(id)]),
    ...connections.map(({ nodeId, nodeName }): [string, string] => [nodeId, nodeName]),
    ...topology.map(({ nodeId, nodeName }): [string, string] => [nodeId, nodeName]),
  ])
  const optionsOf = <Value extends string>(entries: Iterable<[Value, string]>) => [
    {
      label: '',
      options: [...entries]
        .map(([value, label]) => ({ value, label }))
        .sort((first, second) => first.label.localeCompare(second.label, undefined, { numeric: true })),
    },
  ]

  const patch = (changed: Partial<ConnectionFilters>): void => setRouteParams(connectionFilterParams(changed))
  const header = (column: ConnectionSortColumn, label: string): React.JSX.Element => (
    <ColumnHeader
      sort={sort.column === column ? sort.direction : null}
      onSort={() => setRouteParams({ sort: formatConnectionSort(nextConnectionSort(sort, column)) })}
    >
      {label}
    </ColumnHeader>
  )

  if (connections.length === 0) {
    return <p className="text-sm text-muted-foreground">No connections. A client appears here when it connects.</p>
  }
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Filter connections…"
          aria-label="Filter connections by user, id, role, node, wire or room"
          aria-keyshortcuts="/"
          className="w-48 rounded-md border bg-transparent px-2 py-1 text-xs"
        />
        <MultiSelect
          label="Roles"
          groups={optionsOf([...roles].map((role) => [role, role]))}
          selected={filters.roles}
          onChange={(next) => patch({ roles: next })}
        />
        <MultiSelect
          label="Nodes"
          groups={optionsOf(nodeNames)}
          selected={filters.nodes}
          onChange={(next) => patch({ nodes: next })}
        />
        <MultiSelect
          label="Wires"
          groups={optionsOf([...wires].map((family) => [family, FAMILY_LABELS[family]]))}
          selected={filters.wires}
          onChange={(next) => patch({ wires: next })}
        />
        <span role="status" className="ml-1 text-xs tabular-nums text-muted-foreground">
          {connectionFiltersActive(filters)
            ? `${shown.length} of ${plural(connections.length, 'connection')}`
            : plural(connections.length, 'connection')}
        </span>
        {connectionFiltersActive(filters) ? (
          <button
            type="button"
            onClick={() => {
              setText('')
              setRouteParams(RESET)
            }}
            className="ml-auto inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/40"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            Reset
          </button>
        ) : null}
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No connections match the filters.</p>
      ) : (
        <Table>
          <TableHeader>
            {header('user', 'user')}
            {header('role', 'role')}
            {header('node', 'node')}
            {header('wire', 'wire')}
            <ColumnHeader>rooms</ColumnHeader>
            {header('connected', 'connected')}
            <ColumnHeader>id</ColumnHeader>
          </TableHeader>
          <tbody>
            {shown.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                userName={displayNameOf(directory, connection.userId)}
                now={now}
                selected={connection.id === selectedId}
                onSelect={onSelect}
              />
            ))}
          </tbody>
        </Table>
      )}
    </div>
  )
})
