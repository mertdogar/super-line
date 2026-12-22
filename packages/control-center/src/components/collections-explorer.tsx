import * as React from 'react'
import { RefreshCw } from 'lucide-react'
import type { CollectionInfo, InspectedContract } from '@super-line/core'
import { CollectionColumns } from '@/components/collection-columns'
import { LoadError } from '@/components/load-error'
import { CollectionFilters } from '@/components/collection-filters'
import { CollectionList } from '@/components/collection-list'
import { CollectionRowDetail } from '@/components/collection-row-detail'
import { CollectionSchema } from '@/components/collection-schema'
import { CollectionTable } from '@/components/collection-table'
import { Button } from '@/components/ui/button'
import { useCollectionSnapshot } from '@/hooks/use-collection-snapshot'
import { setRouteParams, useRoute } from '@/hooks/use-navigation'
import {
  collectionFields,
  groupCollections,
  isKeySecret,
  parsePreferences,
  rowContains,
  rowId,
  secretReferences,
  shownColumns,
  type CollectionPreferences,
} from '@/lib/collection-fields'
import { hideCredentials, maskSecrets } from '@/lib/secrets'
import { TRACKED_CHANGES } from '@/lib/collection-snapshot'
import { buildQuery, parseConditions, parseSort, toggleSort } from '@/lib/collection-query'
import type { InspectorClient } from '@/lib/inspector-client'
import type { RouteParams } from '@/lib/navigation'
import { queueLensActive } from '@/lib/queue'
import { formatFullTimestamp, formatTimestamp } from '@/lib/time'
import { readStored, writeStored } from '@/lib/storage'
import { cn, messageOf, plural } from '@/lib/utils'

const PREFERENCES_KEY = 'superline.cc.collections'

function usePreferences(): [CollectionPreferences, (patch: Partial<CollectionPreferences>) => void] {
  const [preferences, setPreferences] = React.useState(() => parsePreferences(readStored(PREFERENCES_KEY)))
  const update = React.useCallback(
    (patch: Partial<CollectionPreferences>) =>
      setPreferences((previous) => {
        const next = { ...previous, ...patch }
        writeStored(PREFERENCES_KEY, JSON.stringify(next))
        return next
      }),
    [],
  )
  return [preferences, update]
}

interface CollectionListState {
  /** Null until the server has answered once. */
  collections: CollectionInfo[] | null
  error: string | null
  retry: () => void
}

function useCollectionList(client: InspectorClient | null): CollectionListState {
  const [collections, setCollections] = React.useState<CollectionInfo[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [attempt, setAttempt] = React.useState(0)
  React.useEffect(() => {
    if (!client) return
    let live = true
    setError(null)
    client.listCollections().then(
      (next) => live && setCollections(next),
      (reason: unknown) => live && setError(messageOf(reason)),
    )
    return () => {
      live = false
    }
  }, [client, attempt])
  const retry = React.useCallback(() => setAttempt((previous) => previous + 1), [])
  return { collections, error, retry }
}

function SnapshotStatus({
  asOf,
  loaded,
  shown,
  more,
  changedCount,
  noun,
  loading,
  onReload,
}: {
  asOf: number
  loaded: number
  shown: number
  more: boolean
  changedCount: number
  noun: string
  loading: boolean
  onReload: () => void
}): React.JSX.Element {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
      <span>
        {shown < loaded ? `${shown} of ${plural(loaded, `loaded ${noun}`)} match` : `${plural(loaded, noun)} loaded`}
        {more ? ', more available' : null}
      </span>
      <span title={`Read at ${formatFullTimestamp(asOf)}. The table does not update on its own.`}>
        As of {formatTimestamp(asOf, Date.now())}
        {changedCount > 0 ? (
          <span className="text-foreground">
            {' · '}
            {changedCount >= TRACKED_CHANGES ? `${changedCount}+ ${noun}s` : plural(changedCount, noun)} changed since
          </span>
        ) : null}
      </span>
      <button
        type="button"
        onClick={onReload}
        disabled={loading}
        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-foreground hover:bg-accent/40"
      >
        <RefreshCw className={cn('h-3 w-3', loading && 'motion-safe:animate-spin')} aria-hidden="true" />
        Reload
      </button>
    </div>
  )
}

/** One collection. Keyed by its name, so nothing of one collection carries over to the next. */
function CollectionView({
  client,
  info,
  collections,
  linkToQueues,
  params,
  rememberedColumns,
  onColumns,
}: {
  client: InspectorClient | null
  info: CollectionInfo
  collections: CollectionInfo[]
  linkToQueues: boolean
  params: RouteParams
  rememberedColumns: string[] | undefined
  onColumns: (names: string[] | undefined) => void
}): React.JSX.Element {
  const conditions = React.useMemo(() => parseConditions(params.filter), [params.filter])
  // the query uses what the schema declares; fields guessed from the rows would change it with every answer
  const schemaFields = React.useMemo(() => collectionFields(info), [info])
  const [rowFields, setRowFields] = React.useState(schemaFields)
  const sort = parseSort(params.sort, info, rowFields)
  const queryAt = (now: number): ReturnType<typeof buildQuery> =>
    buildQuery(info, schemaFields, { conditions, idText: params.id ?? '', sort }, now)
  const snapshot = useCollectionSnapshot(client, info, JSON.stringify(queryAt(0)), () => queryAt(Date.now()))

  const { rows, changed } = snapshot
  const fields = React.useMemo(() => collectionFields(info, rows), [info, rows])
  React.useEffect(() => {
    if (rows.length > 0) setRowFields(fields)
  }, [rows, fields])
  const secretFields = React.useMemo(() => secretReferences(info, collections), [info, collections])
  const { maskedRows, ids } = React.useMemo(() => {
    const idByRow = new Map(rows.map((row) => [maskSecrets(row, secretFields).row, rowId(row, info.key)]))
    return { maskedRows: [...idByRow.keys()], ids: idByRow }
  }, [rows, secretFields, info.key])
  const findText = (params.find ?? '').trim()
  const foundRows = React.useMemo(
    () => (findText ? maskedRows.filter((row) => rowContains(row, findText)) : maskedRows),
    [maskedRows, findText],
  )
  const columns = React.useMemo(() => shownColumns(fields, rememberedColumns), [fields, rememberedColumns])

  // a key that is a secret must not end up in the address bar
  const keySecret = isKeySecret(info)
  const [unlistedId, setUnlistedId] = React.useState<string>()
  const selectedId = keySecret ? unlistedId : (unlistedId ?? params.row)
  const select = React.useCallback(
    (id: string | undefined) => {
      const isSecret = keySecret || (id !== undefined && hideCredentials(id) !== id)
      setUnlistedId(isSecret ? id : undefined)
      if (!keySecret) setRouteParams({ row: isSecret ? undefined : id }, { push: true })
    },
    [keySecret],
  )
  const close = React.useCallback(() => select(undefined), [select])

  const narrowed = params.filter !== undefined || params.id !== undefined
  const noun = info.crdt ? 'document' : 'row'
  const answered = snapshot.asOf !== null
  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <CollectionSchema info={info} fields={fields} />
        <CollectionFilters info={info} fields={fields} filterParam={params.filter}>
          <CollectionColumns
            fields={fields}
            shown={columns}
            customized={rememberedColumns !== undefined}
            onChange={onColumns}
          />
          {answered && !snapshot.outdated ? (
            <SnapshotStatus
              asOf={snapshot.asOf!}
              loaded={rows.length}
              shown={foundRows.length}
              more={snapshot.more}
              changedCount={changed.size}
              noun={noun}
              loading={snapshot.loading}
              onReload={snapshot.reload}
            />
          ) : snapshot.loading ? (
            <span role="status" className="ml-auto text-xs text-muted-foreground">
              Loading…
            </span>
          ) : null}
        </CollectionFilters>
        {info.crdt ? (
          <p className="text-xs text-muted-foreground">
            The server does not report new documents, so “changed since” leaves them out.
          </p>
        ) : null}
        {snapshot.error ? (
          <LoadError onRetry={snapshot.reload}>
            Could not read {info.name}: {snapshot.error}
            {answered ? '. The table still shows the rows from before.' : null}
          </LoadError>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">
          {foundRows.length > 0 ? (
            <CollectionTable
              info={info}
              rows={foundRows}
              ids={ids}
              columns={columns}
              sort={sort}
              onSort={(field) => setRouteParams({ sort: toggleSort(sort, field, info) })}
              today={new Date().setHours(0, 0, 0, 0)}
              selectedId={selectedId}
              changed={changed}
              dimmed={snapshot.outdated}
              onSelect={select}
              more={snapshot.more}
              loading={snapshot.loading}
              onLoadMore={snapshot.loadMore}
            />
          ) : answered && !snapshot.outdated ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {rows.length > 0 ? (
                <>
                  <p>
                    None of the {plural(rows.length, `loaded ${noun}`)} contains “{findText}”.
                    {snapshot.more ? ' The rest is not loaded.' : null}
                  </p>
                  {snapshot.more ? (
                    <Button size="xs" variant="outline" onClick={snapshot.loadMore} disabled={snapshot.loading}>
                      Load more {noun}s
                    </Button>
                  ) : null}
                </>
              ) : narrowed ? (
                <>
                  <p>No {noun} matches the filters.</p>
                  <Button size="xs" variant="outline" onClick={() => setRouteParams({ filter: undefined, id: undefined })}>
                    Clear filters
                  </Button>
                </>
              ) : (
                <p>{info.name} is empty.</p>
              )}
            </div>
          ) : null}
        </div>
      </div>
      {selectedId !== undefined ? (
        <CollectionRowDetail
          client={client}
          info={info}
          id={selectedId}
          fields={fields}
          secretFields={secretFields}
          tableIsOlder={changed.has(selectedId) && [...ids.values()].includes(selectedId)}
          linkToQueues={linkToQueues}
          onClose={close}
        />
      ) : null}
    </div>
  )
}

export function CollectionsExplorer({
  client,
  contract,
}: {
  client: InspectorClient | null
  contract: InspectedContract | null
}): React.JSX.Element {
  const { params } = useRoute()
  const { collections, error, retry } = useCollectionList(client)
  const [preferences, updatePreferences] = usePreferences()
  const selectedName = params.collection
  const info = collections?.find((collection) => collection.name === selectedName)

  React.useEffect(() => {
    if (!collections || selectedName) return
    const remembered = collections.find((collection) => collection.name === preferences.last)
    const first = remembered ?? groupCollections(collections, contract)[0]?.collections[0]
    if (first) setRouteParams({ collection: first.name })
  }, [collections, selectedName, preferences.last, contract])

  const openName = info?.name
  React.useEffect(() => {
    if (openName) updatePreferences({ last: openName })
  }, [openName, updatePreferences])

  return (
    // the page brings its own padding, so that the list and the row panel reach the edges
    <div className="-m-4 flex h-[calc(100%+2rem)]">
      {/* with little room, an open row leaves the list out so that the table stays readable */}
      <div className={cn('flex w-56 shrink-0 flex-col border-r', params.row && 'max-[1280px]:hidden')}>
        {error ? (
          <div className="p-1.5">
            <LoadError onRetry={retry}>Could not list the collections: {error}</LoadError>
          </div>
        ) : null}
        {collections === null ? (
          error ? null : (
            <p role="status" className="p-3 text-sm text-muted-foreground">
              Loading collections…
            </p>
          )
        ) : collections.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">
            No collections declared. Add a <code className="text-foreground">collections</code> map to your contract.
          </p>
        ) : (
          <CollectionList collections={collections} contract={contract} selectedName={selectedName} />
        )}
      </div>
      {info && collections ? (
        <CollectionView
          key={info.name}
          client={client}
          info={info}
          collections={collections}
          linkToQueues={queueLensActive(contract)}
          params={params}
          rememberedColumns={preferences.columns[info.name]}
          onColumns={(names) => {
            const { [info.name]: _previous, ...others } = preferences.columns
            updatePreferences({ columns: names ? { ...others, [info.name]: names } : others })
          }}
        />
      ) : collections && collections.length > 0 && selectedName ? (
        <p className="p-4 text-sm">
          This server has no collection named <code>{selectedName}</code>.
        </p>
      ) : null}
    </div>
  )
}
