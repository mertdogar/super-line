import * as React from 'react'
import type { CollectionInfo, InspectedContract } from '@super-line/core'
import { RouteLink } from '@/components/route-link'
import { Badge } from '@/components/ui/badge'
import { groupCollections } from '@/lib/collection-fields'
import { routeTo } from '@/lib/navigation'
import { hasPluginInfo } from '@/lib/plugins'
import { cn, plural } from '@/lib/utils'

/** Every collection, the app's own first and then by the plugin that declares it. */
export function CollectionList({
  collections,
  contract,
  selectedName,
}: {
  collections: CollectionInfo[]
  contract: InspectedContract | null
  selectedName: string | undefined
}): React.JSX.Element {
  const [text, setText] = React.useState('')
  const needle = text.trim().toLowerCase()
  const groups = React.useMemo(
    () =>
      groupCollections(
        collections.filter((collection) => collection.name.toLowerCase().includes(needle)),
        contract,
      ),
    [collections, contract, needle],
  )
  return (
    <>
      <div className="p-1.5">
        <input
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Find a collection…"
          aria-label="Find a collection"
          className="w-full rounded-md border bg-transparent px-2 py-1 text-xs"
        />
      </div>
      <nav aria-label="Collections" className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {groups.map(({ plugin, collections: members }) => (
          <div key={plugin ?? ''} className="mt-3 first:mt-1">
            {hasPluginInfo(contract) ? (
              <div className="px-2 pb-1 text-xs text-muted-foreground">
                {plugin ? <span title={`Declared by the ${plugin} plugin`}>{plugin} plugin</span> : 'App'}
              </div>
            ) : null}
            <ul>
              {members.map((collection) => {
                const referenceCount = Object.keys(collection.references).length
                const selected = collection.name === selectedName
                return (
                  <li key={collection.name}>
                    <RouteLink
                      to={routeTo.collection(collection.name)}
                      aria-current={selected ? 'true' : undefined}
                      className={cn(
                        'flex items-center gap-2 px-2 py-1 text-sm no-underline focus-visible:-outline-offset-2',
                        selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
                      )}
                    >
                      <span className="min-w-0 truncate" title={collection.name}>
                        {collection.name}
                      </span>
                      {collection.crdt ? (
                        <Badge variant="muted" className="ml-auto shrink-0" title="Collaborative (CRDT) documents, opened by id">
                          CRDT
                        </Badge>
                      ) : referenceCount > 0 ? (
                        <span
                          className="ml-auto shrink-0 text-xs text-muted-foreground"
                          title={Object.entries(collection.references)
                            .map(([field, target]) => `${field} → ${target}`)
                            .join('\n')}
                        >
                          {plural(referenceCount, 'ref')}
                        </span>
                      ) : null}
                    </RouteLink>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        {groups.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">No collection name contains “{text}”.</p>
        ) : null}
      </nav>
    </>
  )
}
