import * as React from 'react'
import { X } from 'lucide-react'
import type { InspectedContract, MessageFlavor } from '@super-line/core'
import { ContractEntryDetail, FlavorBadge, type SchemaFormat } from '@/components/contract-entry-detail'
import { MultiSelect, type MultiSelectGroup } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { setRouteParams, useRoute, useTextParam } from '@/hooks/use-navigation'
import {
  contractEntries,
  DIRECTION_LABELS,
  entryRoute,
  filterEntries,
  findEntry,
  groupEntries,
  hasNoSchema,
  HOST_OWNER,
  KIND_LABELS,
  missingSchemaReason,
  SHARED_ROLE,
  type ContractEntry,
} from '@/lib/contract-entries'
import { formatList, formatRoute, mergeParams, parseList } from '@/lib/navigation'
import type { Direction } from '@/lib/plugins'
import { cn } from '@/lib/utils'

const unique = <Value,>(values: Value[]): Value[] => [...new Set(values)]

/** The kinds this contract uses, grouped by direction, so one click on a group filters by direction. */
function kindGroups(entries: readonly ContractEntry[]): MultiSelectGroup<MessageFlavor>[] {
  return (['clientToServer', 'serverToClient'] satisfies Direction[])
    .map((direction) => ({
      label: DIRECTION_LABELS[direction],
      options: unique(
        entries.filter((entry) => entry.direction === direction).map((entry) => entry.message.flavor),
      ).map((kind) => ({ value: kind, label: KIND_LABELS[kind] })),
    }))
    .filter((group) => group.options.length > 0)
}

function EntryRow({
  entry,
  href,
  selected,
}: {
  entry: ContractEntry
  href: string
  selected: boolean
}): React.JSX.Element {
  return (
    <li>
      <a
        href={href}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'flex scroll-mb-8 scroll-mt-10 items-center gap-3 px-3 py-1 text-xs text-muted-foreground hover:bg-accent/40 focus-visible:-outline-offset-2',
          selected && 'bg-accent/60',
        )}
      >
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground" title={entry.message.name}>
          {entry.message.name}
        </span>
        {hasNoSchema(entry.message) ? <span className="shrink-0">schema unavailable</span> : null}
        <span className="w-14 shrink-0 truncate text-right" title={entry.plugin && `From the ${entry.plugin} plugin`}>
          {entry.plugin}
        </span>
        <span className="flex w-24 shrink-0">
          {/* the badge is a tint, and over a selected or hovered row its text would lose contrast */}
          <span className="inline-flex rounded bg-card">
            <FlavorBadge flavor={entry.message.flavor} />
          </span>
        </span>
      </a>
    </li>
  )
}

export function ContractExplorer({ contract }: { contract: InspectedContract }): React.JSX.Element {
  const { params } = useRoute()
  const [text, setText] = useTextParam('text')
  const [format, setFormat] = React.useState<SchemaFormat>('type')
  const listRef = React.useRef<HTMLDivElement>(null)

  const entries = React.useMemo(() => contractEntries(contract), [contract])
  const filters = {
    text,
    kinds: parseList(params.kinds),
    roles: parseList(params.roles),
    plugins: parseList(params.plugins),
  }
  const shown = filterEntries(entries, filters)
  const isFiltered = !!text || filters.kinds.length + filters.roles.length + filters.plugins.length > 0
  const reset = (): void => {
    setText('')
    setRouteParams({ kinds: undefined, roles: undefined, plugins: undefined })
  }

  const roleOptions = unique(entries.map((entry) => entry.role ?? SHARED_ROLE)).map((role) => ({
    value: role,
    label: role,
  }))
  const pluginOptions = unique(entries.map((entry) => entry.plugin ?? HOST_OWNER))
    .sort()
    .map((plugin) => ({ value: plugin, label: plugin === HOST_OWNER ? 'your app' : plugin }))

  const selected = findEntry(entries, params)
  const selectedHref = selected && formatRoute(entryRoute(selected))
  React.useLayoutEffect(() => {
    if (selectedHref) listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedHref])
  const closeDetail = (): void =>
    setRouteParams({ name: undefined, direction: undefined, role: undefined }, { push: true })

  return (
    // the two panes scroll on their own, so the page cancels the padding of the view around it
    <div className="-m-4 flex h-[calc(100%+2rem)]">
      <div className="flex w-120 max-w-1/2 shrink-0 flex-col gap-2 p-4">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Filter by name…"
          aria-label="Filter entries by name"
          className="w-full rounded-md border border-input bg-transparent px-2 py-1 text-xs"
        />
        <div className="flex min-h-7 flex-wrap items-center gap-1.5 text-xs">
          <MultiSelect
            label="Kinds"
            groups={kindGroups(entries)}
            selected={new Set(filters.kinds as MessageFlavor[])}
            onChange={(kinds) => setRouteParams({ kinds: formatList(kinds) })}
          />
          <MultiSelect
            label="Roles"
            groups={[{ label: '', options: roleOptions }]}
            selected={new Set(filters.roles)}
            onChange={(roles) => setRouteParams({ roles: formatList(roles) })}
          />
          {pluginOptions.some((option) => option.value !== HOST_OWNER) ? (
            <MultiSelect
              label="Plugins"
              groups={[{ label: '', options: pluginOptions }]}
              selected={new Set(filters.plugins)}
              onChange={(plugins) => setRouteParams({ plugins: formatList(plugins) })}
            />
          ) : null}
          <span role="status" className="ml-auto tabular-nums text-muted-foreground">
            {shown.length} of {entries.length}
          </span>
          {isFiltered ? (
            <Button size="xs" variant="ghost" onClick={reset}>
              <X className="h-3 w-3" aria-hidden="true" />
              Reset
            </Button>
          ) : null}
        </div>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">This contract declares no requests, events or topics.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No entries match the filters.</p>
        ) : (
          <div ref={listRef} className="min-h-0 overflow-auto rounded-md border">
            {groupEntries(shown).map((group) => (
              <section key={`${group.role ?? ''} ${group.direction}`}>
                <h2 className="sticky top-0 flex items-baseline gap-2 border-b bg-card px-3 py-1.5 text-xs font-normal text-muted-foreground">
                  <span className="text-sm font-semibold text-foreground">{group.role ?? SHARED_ROLE}</span>
                  {DIRECTION_LABELS[group.direction]}
                  <span className="ml-auto tabular-nums">{group.entries.length}</span>
                </h2>
                <ul className="py-1">
                  {group.entries.map((entry) => (
                    <EntryRow
                      key={entry.message.name}
                      entry={entry}
                      href={formatRoute({
                        view: 'contract',
                        params: mergeParams(params, entryRoute(entry).params ?? {}),
                      })}
                      selected={entry === selected}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      {selected ? (
        <ContractEntryDetail
          entry={selected}
          format={format}
          onFormatChange={setFormat}
          missingReason={missingSchemaReason(entries)}
          onClose={closeDetail}
        />
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center border-l p-4 text-sm text-muted-foreground">
          {params.name ? (
            <p>
              The contract has no entry named <span className="break-all font-mono text-foreground">{params.name}</span>
              {params.role ? (
                <>
                  {' '}
                  for the <span className="font-mono text-foreground">{params.role}</span> role
                </>
              ) : null}
              .
            </p>
          ) : (
            <p>Select an entry to read its types.</p>
          )}
        </div>
      )}
    </div>
  )
}
