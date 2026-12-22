import * as React from 'react'
import { CircleAlert, Download, Pause, Play, SlidersHorizontal, X } from 'lucide-react'
import type { ConnDescriptor, InspectorEnvelope, InspectorEvent, NodeStat } from '@super-line/core'
import type { FeedViewState } from '@/hooks/use-feed-view'
import { setRouteParams, useRoute, useTextParam } from '@/hooks/use-navigation'
import {
  ALL_EVENT_TYPES,
  describeEvent,
  emptyFilters,
  eventCategory,
  eventSearchText,
  eventWireFamilies,
  exportCsv,
  exportJson,
  exportJsonl,
  exportRecord,
  filtersActive,
  isErrorEvent,
  formatBytes,
  latencyMsToSlider,
  latencyOf,
  matchesFilters,
  requestKey,
  requestsIn,
  sizeBytesToSlider,
  sliderToLatencyFilter,
  sliderToSizeFilter,
  summarizeEvent,
  TIME_WINDOWS,
  windowAnchor,
  type FeedCategory,
  type FeedFilters,
} from '@/lib/events'
import { formatSpan, formatTime } from '@/lib/time'
import { describeReach, type FeedEntry } from '@/lib/feed-buffer'
import { filterParams, filtersFromParams } from '@/lib/feed-filters'
import { maskEvent, maskEventIds } from '@/lib/feed-secrets'
import { arrivedWhilePaused, sortBy, togglePause, type SortColumn } from '@/lib/feed-view'
import { rowTop, scrollToShow, visibleRows, type RowList } from '@/lib/feed-window'
import { shortId } from '@/lib/identity'
import { feedAction } from '@/lib/shortcuts'
import { FAMILY_LABELS, transportsOf, type TransportFamily } from '@/lib/transport'
import { FeedRow, FeedRowDetail, ROW_HEIGHT } from '@/components/feed-row'
import { MultiSelect, type MultiSelectGroup } from '@/components/multi-select'
import { Popover } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { ColumnHeader, TableHeader } from '@/components/ui/table'
import { cn } from '@/lib/utils'

const CATEGORIES: { id: FeedCategory; label: string }[] = [
  { id: 'lifecycle', label: 'Lifecycle' },
  { id: 'requests', label: 'Requests' },
  { id: 'events', label: 'Events' },
  { id: 'collections', label: 'Collections' },
  { id: 'env', label: 'Env' },
]
const TYPE_GROUPS: MultiSelectGroup[] = CATEGORIES.map((category) => ({
  label: category.label,
  options: ALL_EVENT_TYPES.filter((type) => eventCategory(type) === category.id).map((type) => ({
    value: type,
    label: type,
  })),
}))

const TOOLBAR_BUTTON = 'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors'
const TOOLBAR_BUTTON_IDLE = 'text-muted-foreground hover:bg-accent/40'

const OVERSCAN = 8
/** Stands in for the height of an unfolded row until it is measured. */
const DETAIL_HEIGHT_GUESS = 200

/** Options for a dynamic filter, with any selected-but-vanished values kept so they stay uncheckable. */
function optionsWithSelected<T extends string>(
  options: { value: T; label: string }[],
  selected: Set<T>,
  labelFor: (v: T) => string,
): { value: T; label: string }[] {
  const present = new Set(options.map((o) => o.value))
  const stale = [...selected].filter((v) => !present.has(v)).map((v) => ({ value: v, label: labelFor(v) }))
  return [...options, ...stale]
}

const EXPORT_FORMATS = ['json', 'jsonl', 'csv'] as const
type ExportFormat = (typeof EXPORT_FORMATS)[number]

function download(text: string, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function ExportMenu({
  disabled,
  onExport,
}: {
  disabled: boolean
  onExport: (format: ExportFormat) => void
}): React.JSX.Element {
  return (
    <Popover
      label="Export format"
      align="right"
      className="w-48"
      trigger={(triggerProps) => (
        <button
          {...triggerProps}
          disabled={disabled}
          className={cn(TOOLBAR_BUTTON, TOOLBAR_BUTTON_IDLE, 'disabled:pointer-events-none disabled:opacity-50')}
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export
        </button>
      )}
    >
      {(close) => (
        <>
          <p className="px-2 py-1 text-xs text-muted-foreground">The listed events, with likely secrets masked.</p>
          {EXPORT_FORMATS.map((format) => (
            <button
              type="button"
              key={format}
              onClick={() => {
                close()
                onExport(format)
              }}
              className="w-full rounded px-2 py-1 text-left text-xs uppercase hover:bg-accent/40 focus-visible:-outline-offset-2"
            >
              {format}
            </button>
          ))}
        </>
      )}
    </Popover>
  )
}

type Range = [number, number]

function RangeSlider({
  label,
  position,
  describe,
  onCommit,
}: {
  label: string
  position: Range
  describe: (position: Range) => string
  onCommit: (position: Range) => void
}): React.JSX.Element {
  // the filter lives in the URL, which can't take a write per pixel, so a drag applies when it ends
  const [dragged, setDragged] = React.useState<Range | null>(null)
  const shown = dragged ?? position
  return (
    <div role="group" aria-label={label}>
      <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{describe(shown)}</span>
      </div>
      <Slider
        value={shown}
        min={0}
        max={1000}
        step={1}
        onValueChange={(next) => setDragged(next as Range)}
        onValueCommit={(next) => {
          setDragged(null)
          onCommit(next as Range)
        }}
      />
    </div>
  )
}

/** Latency + Size range sliders, collapsed behind one "Range" popover so the toolbar stays legible. */
function RangePopover({
  latency,
  size,
  onChange,
}: {
  latency: Range | null
  size: Range | null
  onChange: (patch: Partial<FeedFilters>) => void
}): React.JSX.Element {
  const active = latency !== null || size !== null
  const positionOf = (range: Range | null, toSlider: (value: number) => number): Range =>
    range ? [Math.round(toSlider(range[0]) * 1000), Math.round(toSlider(range[1]) * 1000)] : [0, 1000]
  return (
    <Popover
      label="Latency and size range"
      className="flex w-72 flex-col gap-3 p-3"
      trigger={(triggerProps) => (
        <button
          {...triggerProps}
          className={cn(TOOLBAR_BUTTON, active ? 'bg-accent text-accent-foreground' : TOOLBAR_BUTTON_IDLE)}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          Range
        </button>
      )}
    >
      <RangeSlider
        label="Latency"
        position={positionOf(latency, latencyMsToSlider)}
        describe={(position) => {
          const range = sliderToLatencyFilter(...position)
          return range ? `${formatSpan(range[0])}–${formatSpan(range[1])}` : 'any'
        }}
        onCommit={(position) => onChange({ latency: sliderToLatencyFilter(...position) })}
      />
      <RangeSlider
        label="Size"
        position={positionOf(size, sizeBytesToSlider)}
        describe={(position) => {
          const range = sliderToSizeFilter(...position)
          return range ? `${formatBytes(Math.round(range[0]))}–${formatBytes(Math.round(range[1]))}` : 'any'
        }}
        onCommit={(position) => onChange({ size: sliderToSizeFilter(...position) })}
      />
    </Popover>
  )
}

export function LiveFeed({
  feed,
  view,
  onViewChange,
  resolver,
  secrets,
  connections,
  topology,
}: FeedViewState & {
  connections: ConnDescriptor[]
  topology: NodeStat[]
}): React.JSX.Element {
  const { params } = useRoute()
  const [text, setText] = useTextParam('text')
  const filters = React.useMemo(() => ({ ...filtersFromParams(params), text: text.trim() }), [params, text])
  const changeFilters = (patch: Partial<FeedFilters>): void => setRouteParams(filterParams(patch))

  const paused = view.frozen !== null
  const source = view.frozen?.feed ?? feed
  const arrived = arrivedWhilePaused(view, feed)

  // while live with a relative time window, advance the wall-clock anchor on a timer even if no new
  // events arrive — otherwise a stalled feed freezes "last 15s" at the last event's render time
  const [, forceTick] = React.useState(0)
  const windowing = !paused && filters.windowMs !== null
  React.useEffect(() => {
    if (!windowing) return
    const id = setInterval(() => forceTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [windowing])
  const now = Date.now()
  const nowAnchor = windowAnchor(paused, view.frozen?.at ?? null, now) // live → real now; paused → freeze time
  const filterAnchor = windowing ? nowAnchor : (view.frozen?.at ?? 0)

  // requests over the whole buffer, so a response can pair even if its request is filtered out
  const requests = React.useMemo(() => requestsIn(source.entries.map((entry) => entry.envelope)), [source])
  const requestOf = ({ event }: InspectorEnvelope): InspectorEvent | undefined => requests.get(requestKey(event) ?? '')?.event
  // an event's text only changes with the names, and is what makes filtering thousands of rows slow
  const searchTexts = React.useMemo(() => new WeakMap<FeedEntry, string>(), [resolver, secrets])
  const rows = React.useMemo(() => {
    const matching = source.entries.filter((entry) =>
      matchesFilters(entry.envelope, filters, {
        get searchText() {
          let searchText = searchTexts.get(entry)
          if (searchText === undefined) {
            const { event } = entry.envelope
            // the text holds an error's message, which can repeat a secret of the payload
            const shown = isErrorEvent(event) ? maskEvent(event, secrets, requestOf(entry.envelope)).event : maskEventIds(event, secrets)
            searchText = eventSearchText(shown, resolver)
            searchTexts.set(entry, searchText)
          }
          return searchText
        },
        get latency() {
          return latencyOf(entry.envelope, requests)
        },
        get families() {
          return eventWireFamilies(entry.envelope.event, resolver)
        },
        receivedAt: entry.receivedAt,
        nowAnchor: filterAnchor,
      }),
    )
    const { sort } = view
    if (!sort) return matching
    const valueOf = ({ envelope }: FeedEntry): number =>
      sort.column === 'time'
        ? envelope.ts
        : ((sort.column === 'size' ? envelope.byteSize : latencyOf(envelope, requests)) ?? -1)
    return matching.sort((a, b) => (valueOf(a) - valueOf(b)) * (sort.direction === 'asc' ? 1 : -1))
  }, [source, filters, requests, resolver, secrets, searchTexts, filterAnchor, view.sort])
  // in-view maxes the bars scale against (relative length)
  const { maxBytes, maxLatency } = React.useMemo(() => {
    let maxBytes = 0
    let maxLatency = 0
    for (const { envelope } of rows) {
      maxBytes = Math.max(maxBytes, envelope.byteSize ?? 0)
      maxLatency = Math.max(maxLatency, latencyOf(envelope, requests) ?? 0)
    }
    return { maxBytes, maxLatency }
  }, [rows, requests])

  // Only the rows in view are rendered. The table says how many there are, and spacers stand in for the rest.
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const headerRef = React.useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(0)
  const [openIds, setOpenIds] = React.useState<ReadonlySet<number>>(new Set())
  const [detailHeights, setDetailHeights] = React.useState<ReadonlyMap<number, number>>(new Map())
  const [activeId, setActiveId] = React.useState<number | null>(null)
  const pendingFocus = React.useRef<number | null>(null)

  const hasRows = rows.length > 0
  React.useLayoutEffect(() => {
    const scrollBox = scrollRef.current
    if (!scrollBox) return
    const measure = (): void => setViewportHeight(scrollBox.clientHeight - (headerRef.current?.offsetHeight ?? ROW_HEIGHT))
    measure()
    setScrollTop(scrollBox.scrollTop)
    const observer = new ResizeObserver(measure)
    observer.observe(scrollBox)
    return () => observer.disconnect()
  }, [hasRows])

  const list = React.useMemo<RowList>(() => {
    const unfolded: { index: number; height: number }[] = []
    if (openIds.size > 0)
      rows.forEach((entry, index) => {
        if (openIds.has(entry.id)) unfolded.push({ index, height: detailHeights.get(entry.id) ?? DETAIL_HEIGHT_GUESS })
      })
    return { count: rows.length, rowHeight: ROW_HEIGHT, unfolded }
  }, [rows, openIds, detailHeights])

  // New rows arrive on top. Whoever scrolled down, unfolded a row or moved to one is reading, so that row stays put.
  const heldRow = React.useRef<{ id: number; top: number } | null>(null)
  const held = heldRow.current
  const heldIndex = held ? rows.findIndex((entry) => entry.id === held.id) : -1
  // part of this render already: a window at the old position would drop the row, and its focus, for one frame
  const moved = held && heldIndex !== -1 ? rowTop(list, heldIndex) - held.top : 0
  const viewport = { scrollTop: Math.max(0, scrollTop + moved), height: viewportHeight }
  const rowWindow = visibleRows(list, { ...viewport, overscan: OVERSCAN })
  const rendered = rows.slice(rowWindow.start, rowWindow.end)

  const scrollTo = React.useCallback((top: number): void => {
    if (!scrollRef.current) return
    scrollRef.current.scrollTop = top
    setScrollTop(scrollRef.current.scrollTop)
  }, [])

  // before the row to hold is chosen below, because that can be the focused one
  React.useLayoutEffect(() => {
    if (pendingFocus.current === null) return
    const button = scrollRef.current?.querySelector<HTMLElement>(`[data-feed-row="${pendingFocus.current}"]`)
    if (!button) return
    pendingFocus.current = null
    button.focus({ preventScroll: true })
  })

  React.useLayoutEffect(() => {
    if (held && moved !== 0) {
      heldRow.current = { id: held.id, top: held.top + moved }
      scrollTo(scrollRef.current!.scrollTop + moved)
      return
    }
    const focusedRow = (document.activeElement as HTMLElement | null)?.dataset.feedRow
    const readIndex =
      scrollTop > 0
        ? rowWindow.first
        : rows.findIndex(
            (entry, index) =>
              index < rowWindow.end && (openIds.has(entry.id) || String(entry.id) === focusedRow),
          )
    const read = rows[readIndex]
    heldRow.current = read ? { id: read.id, top: rowTop(list, readIndex) } : null
  })

  const backToTop = (): void => {
    heldRow.current = null
    scrollTo(0)
  }
  const onPauseToggle = (): void => {
    onViewChange(togglePause(view, feed, Date.now()))
    if (paused) backToTop()
  }
  const onSort = (column: SortColumn): void => {
    onViewChange(sortBy(view, column, feed, Date.now()))
    backToTop()
  }
  const toggleRow = React.useCallback((id: number): void => {
    setActiveId(id)
    setOpenIds((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const onDetailHeight = React.useCallback(
    (id: number, height: number): void =>
      setDetailHeights((previous) => (previous.get(id) === height ? previous : new Map(previous).set(id, height))),
    [],
  )

  const goToRow = (index: number): void => {
    const target = rows[Math.max(0, Math.min(rows.length - 1, index))]
    if (!target) return
    setActiveId(target.id)
    pendingFocus.current = target.id
    scrollTo(scrollToShow(list, rows.indexOf(target), viewport))
  }
  const moveBy = (step: 1 | -1): void => {
    const activeIndex = rows.findIndex((entry) => entry.id === activeId)
    goToRow(activeIndex === -1 ? rowWindow.first : activeIndex + step)
  }
  const onRowKeyDown = (event: React.KeyboardEvent): void => {
    if (!(event.target as HTMLElement).dataset.feedRow) return
    if (event.key === 'ArrowDown') moveBy(1)
    else if (event.key === 'ArrowUp') moveBy(-1)
    else if (event.key === 'Home') goToRow(0)
    else if (event.key === 'End') goToRow(rows.length - 1)
    else return
    event.preventDefault()
  }

  const onShortcut = React.useRef<(event: KeyboardEvent) => void>(() => {})
  React.useLayoutEffect(() => {
    onShortcut.current = (event) => {
      const action = feedAction(event, event.target instanceof Element ? event.target : null)
      if (!action) return
      event.preventDefault()
      if (action === 'pause') onPauseToggle()
      else if (action === 'errors') changeFilters({ errorsOnly: !filters.errorsOnly })
      else moveBy(action === 'next' ? 1 : -1)
    }
  })
  React.useEffect(() => {
    const listener = (event: KeyboardEvent): void => onShortcut.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  // Node/wire option lists keep any selected-but-vanished value so a stale filter stays uncheckable.
  const nodeGroups: MultiSelectGroup[] = [
    {
      label: '',
      options: optionsWithSelected(
        topology.map((n) => ({ value: n.nodeId, label: n.nodeName })),
        filters.nodes,
        (id) => resolver.nodeName(id),
      ),
    },
  ]
  const wireFamilies = transportsOf(connections).map((w) => w.family)
  const wireGroups: MultiSelectGroup<TransportFamily>[] = [
    {
      label: '',
      options: optionsWithSelected(
        wireFamilies.map((fam) => ({ value: fam, label: FAMILY_LABELS[fam] })),
        filters.wires,
        (fam) => FAMILY_LABELS[fam],
      ),
    },
  ]
  const filteredConnection = filters.conn === null ? undefined : resolver.conn(filters.conn)
  const filteredConnectionName =
    filteredConnection && describeEvent({ type: 'connect', descriptor: filteredConnection }, resolver).who

  // export exactly the rows of the list (filters, pause and sort respected), in display order
  const onExport = (format: ExportFormat): void => {
    const records = rows.map(({ envelope }) => {
      const { event } = maskEvent(envelope.event, secrets, requestOf(envelope))
      return exportRecord({ ...envelope, event }, summarizeEvent(event, resolver), latencyOf(envelope, requests), resolver)
    })
    const exportedAt = new Date().toISOString()
    const filename = `live-feed-${exportedAt.replace(/[:.]/g, '-')}.${format}`
    if (format === 'json') {
      const nodes = topology.map((n) => ({ nodeId: n.nodeId, nodeName: n.nodeName }))
      download(exportJson(records, { exportedAt, filters, nodes }), filename, 'application/json')
    } else if (format === 'jsonl') {
      download(exportJsonl(records), filename, 'application/x-ndjson')
    } else {
      download(exportCsv(records), filename, 'text/csv')
    }
  }

  const sortable = (column: SortColumn): { sort: 'asc' | 'desc' | null; onSort: () => void } => ({
    sort: view.sort?.column === column ? view.sort.direction : null,
    onSort: () => onSort(column),
  })
  const sortTitle = paused ? undefined : 'Sorting pauses the feed'
  const tabbableId = rendered.some((entry) => entry.id === activeId) ? activeId : rows[rowWindow.first]?.id

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {/* facets */}
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filter…"
          aria-label="Filter events"
          title="Matches the type, summary, names, ids and error messages"
          className="w-36 rounded-md border bg-transparent px-2 py-1 text-xs"
        />
        {filters.conn !== null ? (
          <button
            type="button"
            onClick={() => changeFilters({ conn: null })}
            title={`Only connection ${filters.conn}. Click to show all connections`}
            className={cn(TOOLBAR_BUTTON, 'bg-accent text-accent-foreground')}
          >
            Connection: {filteredConnectionName ? `${filteredConnectionName} · ` : ''}
            <span className="font-mono">{shortId(filters.conn)}</span>
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
        <MultiSelect
          label="Types"
          groups={TYPE_GROUPS}
          selected={filters.types}
          onChange={(types) => changeFilters({ types })}
        />
        {topology.length > 1 || filters.nodes.size > 0 ? (
          <MultiSelect
            label="Nodes"
            groups={nodeGroups}
            selected={filters.nodes}
            onChange={(nodes) => changeFilters({ nodes })}
          />
        ) : null}
        {wireFamilies.length > 1 || filters.wires.size > 0 ? (
          <MultiSelect
            label="Wires"
            groups={wireGroups}
            selected={filters.wires}
            onChange={(wires) => changeFilters({ wires })}
          />
        ) : null}
        <button
          type="button"
          onClick={() => changeFilters({ errorsOnly: !filters.errorsOnly })}
          aria-pressed={filters.errorsOnly}
          aria-keyshortcuts="e"
          title="Show only errors (press e)"
          className={cn(
            TOOLBAR_BUTTON,
            filters.errorsOnly ? 'border-destructive/50 bg-destructive/15 text-destructive' : TOOLBAR_BUTTON_IDLE,
          )}
        >
          <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
          Errors
        </button>

        <span className="mx-0.5 hidden h-5 w-px shrink-0 bg-border sm:block" aria-hidden="true" />

        {/* time window + range */}
        <div role="group" aria-label="Time window" className="inline-flex overflow-hidden rounded-md border text-xs">
          {TIME_WINDOWS.map((w) => (
            <button
              type="button"
              key={w.label}
              onClick={() => changeFilters({ windowMs: w.ms })}
              aria-pressed={filters.windowMs === w.ms}
              title={w.ms === null ? 'Everything the feed still has' : `The last ${w.label}`}
              className={cn(
                'px-2 py-1 transition-colors focus-visible:-outline-offset-2',
                filters.windowMs === w.ms ? 'bg-accent text-accent-foreground' : TOOLBAR_BUTTON_IDLE,
              )}
            >
              {w.label}
            </button>
          ))}
        </div>
        <RangePopover latency={filters.latency} size={filters.size} onChange={changeFilters} />

        {/* actions — pinned right */}
        <div className="ml-auto flex items-center gap-1.5">
          {filtersActive(filters) ? (
            <button
              type="button"
              onClick={() => {
                setText('')
                changeFilters(emptyFilters())
              }}
              className={cn(TOOLBAR_BUTTON, TOOLBAR_BUTTON_IDLE)}
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Reset
            </button>
          ) : null}
          <ExportMenu disabled={!hasRows} onExport={onExport} />
          <button
            type="button"
            onClick={onPauseToggle}
            aria-keyshortcuts="p"
            title={paused ? 'Resume the live feed (press p)' : 'Hold these rows still (press p)'}
            className={cn(
              TOOLBAR_BUTTON,
              // paused is a held/active toggle, not "live" — cyan is reserved for the live signal
              paused ? 'bg-accent tabular-nums text-accent-foreground' : TOOLBAR_BUTTON_IDLE,
            )}
          >
            {paused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
            {paused ? `Resume · ${arrived.toLocaleString()} new` : 'Pause'}
          </button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        <span className="tabular-nums text-foreground">
          {filtersActive(filters)
            ? `${rows.length.toLocaleString()} of ${source.entries.length.toLocaleString()} events`
            : source.entries.length === 1
              ? '1 event'
              : `${source.entries.length.toLocaleString()} events`}
        </span>
        {view.frozen ? ` · Paused at ${formatTime(view.frozen.at)}` : ''} ·{' '}
        {describeReach(source, nowAnchor, filters.windowMs)}
      </p>

      {hasRows ? (
        <div
          ref={scrollRef}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          className="@container min-h-0 overflow-auto rounded-md border [overflow-anchor:none]"
        >
          <table
            aria-rowcount={rows.length + 1}
            className="w-full min-w-[57rem] table-fixed border-separate border-spacing-0 text-sm"
          >
            <TableHeader>
              <ColumnHeader className="w-44">
                <div ref={headerRef}>type</div>
              </ColumnHeader>
              <ColumnHeader>what</ColumnHeader>
              <ColumnHeader className="w-28 @max-6xl:w-24">who</ColumnHeader>
              <ColumnHeader className="w-20">
                <span title="The node that reported the event. For a row change, the node that wrote it, or every node when they follow a shared database">node</span>
              </ColumnHeader>
              <ColumnHeader className="w-36 @max-6xl:w-26" {...sortable('time')}>
                <span title={sortTitle}>time</span>
              </ColumnHeader>
              <ColumnHeader className="w-26 text-right @max-6xl:w-20" {...sortable('size')}>
                <span title={sortTitle}>size</span>
              </ColumnHeader>
              <ColumnHeader className="w-26 text-right @max-6xl:w-24" {...sortable('latency')}>
                <span title={sortTitle}>latency</span>
              </ColumnHeader>
              <ColumnHeader className="w-28 @max-6xl:w-26">wire</ColumnHeader>
            </TableHeader>
            <tbody onKeyDown={onRowKeyDown}>
              <tr aria-hidden="true" style={{ height: rowWindow.before }} />
              {rendered.map((entry, offset) => (
                <React.Fragment key={entry.id}>
                  <FeedRow
                    entry={entry}
                    rowIndex={rowWindow.start + offset + 2}
                    resolver={resolver}
                    secrets={secrets}
                    latency={latencyOf(entry.envelope, requests)}
                    maxBytes={maxBytes}
                    maxLatency={maxLatency}
                    now={now}
                    open={openIds.has(entry.id)}
                    tabbable={entry.id === tabbableId}
                    onToggle={toggleRow}
                  />
                  {openIds.has(entry.id) ? (
                    <FeedRowDetail
                      entry={entry}
                      request={requestOf(entry.envelope)}
                      resolver={resolver}
                      secrets={secrets}
                      onHeight={onDetailHeight}
                    />
                  ) : null}
                </React.Fragment>
              ))}
              <tr aria-hidden="true" style={{ height: rowWindow.after }} />
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {source.entries.length === 0 ? 'Waiting for events…' : 'No events match these filters.'}
        </p>
      )}
    </div>
  )
}
