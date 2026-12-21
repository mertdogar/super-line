import * as React from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { CollectionInfo } from '@super-line/core'
import type { InspectorClient } from '@/lib/inspector-client'
import { useCollectionRow } from '@/hooks/use-collection-snapshot'
import { CollectionError } from '@/components/collection-error'
import { DetailPanel } from '@/components/detail-panel'
import { Json } from '@/components/json-view'
import { RouteLink } from '@/components/route-link'
import { Button } from '@/components/ui/button'
import { cellOf, isKeySecret, isStoreField, MASK, maskSecrets, type Field, type Row } from '@/lib/collection-fields'
import { formatDuration } from '@/lib/events'
import { routeTo } from '@/lib/navigation'
import { formatFullTimestamp, formatTimestamp, QUEUE_JOBS_COLLECTION } from '@/lib/queue'

/** What the store and the references say about a row; its own fields are in the JSON below. */
function RowFacts({ row, fields }: { row: Row; fields: Field[] }): React.JSX.Element {
  const facts = fields.filter((field) => isStoreField(field.name) || field.references)
  return (
    <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs tabular-nums">
      {facts.map((field) => {
        const cell = cellOf(row, field)
        if (cell.kind !== 'time' && cell.kind !== 'reference') return null
        return (
          <React.Fragment key={field.name}>
            <dt className="text-muted-foreground">{field.label}</dt>
            <dd className="min-w-0 break-words">
              {cell.kind === 'time' ? (
                <span title={formatFullTimestamp(cell.ms)}>
                  {formatTimestamp(cell.ms, Date.now())}
                  <span className="text-muted-foreground"> · {formatDuration(cell.ms)} ago</span>
                </span>
              ) : (
                <>
                  <RouteLink to={routeTo.collection(cell.collection, cell.text)} className="break-all font-mono">
                    {cell.text}
                  </RouteLink>
                  <span className="text-muted-foreground"> in {cell.collection}</span>
                </>
              )}
            </dd>
          </React.Fragment>
        )
      })}
    </dl>
  )
}

function RowBody({
  row,
  fields,
  secretFields,
}: {
  row: Row
  fields: Field[]
  secretFields: ReadonlySet<string>
}): React.JSX.Element {
  const [revealed, setRevealed] = React.useState(false)
  const { row: maskedRow, masked } = React.useMemo(() => maskSecrets(row, secretFields), [row, secretFields])
  const shownRow = React.useMemo(
    () => Object.fromEntries(Object.entries(revealed ? row : maskedRow).filter(([name]) => !isStoreField(name))),
    [revealed, row, maskedRow],
  )
  return (
    <>
      <RowFacts row={maskedRow} fields={fields} />
      {masked.length > 0 ? (
        <div className="mt-3 rounded-md border p-3 text-xs">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 break-words">
              {revealed ? 'Showing' : 'Masked'}{' '}
              <span className="font-mono">{masked.join(', ')}</span>
            </p>
            <Button
              size="xs"
              variant="outline"
              className="shrink-0"
              onClick={() => setRevealed((wasRevealed) => !wasRevealed)}
              aria-pressed={revealed}
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
              {revealed ? 'Hide' : 'Reveal'}
            </Button>
          </div>
          <p className="mt-2 text-muted-foreground">
            Only this page hides it: the value already reached the browser. To keep it on the server, set{' '}
            <code>{`inspector({ redact: [${masked.map((name) => `'${name}'`).join(', ')}] })`}</code>.
          </p>
        </div>
      ) : null}
      <div className="mt-3">
        <Json data={shownRow} className="max-h-none" />
      </div>
    </>
  )
}

/** One row, read by its key and kept current, so it also opens when the table has not loaded it. */
export function CollectionRowDetail({
  client,
  info,
  id,
  fields,
  secretFields,
  tableIsOlder,
  linkToQueues,
  onClose,
}: {
  client: InspectorClient | null
  info: CollectionInfo
  id: string
  fields: Field[]
  secretFields: ReadonlySet<string>
  /** This row changed after the table was loaded, so the two can differ. */
  tableIsOlder: boolean
  linkToQueues: boolean
  onClose: () => void
}): React.JSX.Element {
  const { row, loading, error, retry } = useCollectionRow(client, info, id)
  const shownId = isKeySecret(info) ? MASK : id
  const noun = info.crdt ? 'document' : 'row'
  return (
    <DetailPanel label={`${info.name} ${noun} ${shownId}`} onClose={onClose} placement="sibling">
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 text-sm font-semibold">
          {info.name} <span className="break-all font-mono text-xs font-normal">{shownId}</span>
        </h3>
        <Button size="sm" variant="ghost" onClick={onClose} className="-my-1.5">
          close
        </Button>
      </div>
      {linkToQueues && info.name === QUEUE_JOBS_COLLECTION ? (
        <RouteLink to={routeTo.queueJob(id)} className="text-xs">
          Open this job in Queues
        </RouteLink>
      ) : null}
      {tableIsOlder && row ? (
        <p className="mt-2 text-xs text-muted-foreground">Current. The table shows this {noun} as it was before.</p>
      ) : null}
      {error ? (
        <div className="mt-3">
          <CollectionError onRetry={retry}>
            Could not read this {noun}: {error}
          </CollectionError>
        </div>
      ) : null}
      {row ? (
        <RowBody key={id} row={row} fields={fields} secretFields={secretFields} />
      ) : loading ? (
        <p className="mt-3 text-sm text-muted-foreground">Loading…</p>
      ) : error ? null : (
        <p className="mt-3 text-sm">
          {info.name} has no {noun} with this {info.key}. It was deleted, or it never existed.
        </p>
      )}
    </DetailPanel>
  )
}
