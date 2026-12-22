import * as React from 'react'
import { History } from 'lucide-react'
import type { CollectionInfo, OrderBy } from '@super-line/core'
import { RouteLink } from '@/components/route-link'
import { ColumnHeader, RowButton, rowClick, Table, TableHeader } from '@/components/ui/table'
import { cellOf, isSortable, isStoreField, type Field, type Row } from '@/lib/collection-fields'
import { MASK } from '@/lib/secrets'
import { routeTo } from '@/lib/navigation'
import { formatFullTimestamp, formatTimestamp } from '@/lib/time'
import { cn } from '@/lib/utils'

function CellContent({ row, field, today }: { row: Row; field: Field; today: number }): React.JSX.Element {
  const cell = cellOf(row, field)
  switch (cell.kind) {
    case 'missing':
      return <span className="text-muted-foreground">—</span>
    case 'masked':
      return (
        <span className="text-muted-foreground" title="Masked, because it looks like a secret">
          {MASK}
        </span>
      )
    case 'time':
      return (
        <span className="tabular-nums" title={formatFullTimestamp(cell.ms)}>
          {formatTimestamp(cell.ms, today)}
        </span>
      )
    case 'reference':
      return (
        <RouteLink
          to={routeTo.collection(cell.collection, cell.text)}
          title={`${cell.text} in ${cell.collection}`}
          className="font-mono"
        >
          {cell.text}
        </RouteLink>
      )
    case 'code':
      return (
        <span className="font-mono text-muted-foreground" title={cell.text}>
          {cell.text}
        </span>
      )
    case 'text':
      return (
        <span className="tabular-nums" title={cell.text}>
          {cell.text}
        </span>
      )
  }
}

const TableRow = React.memo(function TableRow({
  row,
  id,
  columns,
  today,
  selected,
  changed,
  onSelect,
}: {
  row: Row
  /** Undefined when the server redacts the key, so there is nothing to open the row by. */
  id: string | undefined
  columns: Field[]
  today: number
  selected: boolean
  changed: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  const [key, ...rest] = columns
  const keyCell = key ? <CellContent row={row} field={{ ...key, references: undefined }} today={today} /> : null
  return (
    <tr
      {...(id === undefined ? {} : rowClick(() => onSelect(id)))}
      className={cn(
        'border-b text-xs last:border-0 hover:bg-accent/40',
        id !== undefined && 'cursor-pointer',
        selected && 'bg-accent/60',
      )}
    >
      <td className="px-3 py-1.5">
        <span className="flex max-w-72 items-center gap-1.5">
          {id === undefined ? (
            keyCell
          ) : (
            <RowButton aria-expanded={selected} onClick={() => onSelect(id)} className="block truncate font-mono">
              {keyCell}
            </RowButton>
          )}
          {changed ? (
            <span title="Changed since the table was loaded" className="shrink-0 text-muted-foreground">
              <History className="h-3 w-3" aria-label="Changed since the table was loaded" />
            </span>
          ) : null}
        </span>
      </td>
      {rest.map((field) => (
        <td key={field.name} className="max-w-64 truncate whitespace-nowrap px-3 py-1.5">
          <CellContent row={row} field={field} today={today} />
        </td>
      ))}
    </tr>
  )
})

export function CollectionTable({
  info,
  rows,
  ids,
  columns,
  sort,
  onSort,
  today,
  selectedId,
  changed,
  dimmed,
  onSelect,
  more,
  loading,
  onLoadMore,
}: {
  info: CollectionInfo
  /** Masked rows. */
  rows: Row[]
  /** The key of each row, which `rows` may show masked. */
  ids: ReadonlyMap<Row, string | undefined>
  columns: Field[]
  sort: OrderBy
  onSort: (field: string) => void
  today: number
  selectedId: string | undefined
  changed: ReadonlySet<string>
  /** The rows do not answer the current filters yet. */
  dimmed: boolean
  onSelect: (id: string) => void
  more: boolean
  loading: boolean
  onLoadMore: () => void
}): React.JSX.Element {
  return (
    <Table className={cn(dimmed && 'cc-stale')}>
      <TableHeader>
        {columns.map((field) => (
          <ColumnHeader
            key={field.name}
            className="whitespace-nowrap"
            sort={sort.field === field.name ? sort.dir : null}
            onSort={isSortable(field, info) ? () => onSort(field.name) : undefined}
          >
            {/* field names are case-sensitive */}
            <span
              className="normal-case tracking-normal"
              title={
                isStoreField(field.name)
                  ? 'Kept by the collection store, not part of the row. Sorting by it reads the whole collection.'
                  : undefined
              }
            >
              {field.label}
            </span>
          </ColumnHeader>
        ))}
      </TableHeader>
      <tbody aria-busy={dimmed}>
        {rows.map((row, index) => {
          const id = ids.get(row)
          return (
            <TableRow
              key={id ?? index}
              row={row}
              id={id}
              columns={columns}
              today={today}
              selected={id !== undefined && id === selectedId}
              changed={id !== undefined && changed.has(id)}
              onSelect={onSelect}
            />
          )
        })}
      </tbody>
      {more ? (
        <tfoot>
          <tr>
            <td colSpan={columns.length} className="border-t">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loading}
                className="sticky left-0 w-full px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground focus-visible:-outline-offset-2"
              >
                {loading ? 'Loading…' : 'Load more rows'}
              </button>
            </td>
          </tr>
        </tfoot>
      ) : null}
    </Table>
  )
}
