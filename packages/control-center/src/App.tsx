import * as React from 'react'
import {
  Blocks,
  Boxes,
  FileText,
  Keyboard,
  LibraryBig,
  ListTodo,
  Network,
  PanelRight,
  Radio,
  Settings,
  Table2,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useInspector, type InspectorCredentials } from '@/hooks/use-inspector'
import { useCluster } from '@/hooks/use-cluster'
import { useFeedView } from '@/hooks/use-feed-view'
import { useDirectory } from '@/hooks/use-directory'
import { navigate, setRouteParams, useRoute } from '@/hooks/use-navigation'
import { Badge } from '@/components/ui/badge'
import { Banner } from '@/components/ui/banner'
import { Button } from '@/components/ui/button'
import { TopologyGraph } from '@/components/topology-graph'
import { RoomLens } from '@/components/room-lens'
import { ConnectionsTable } from '@/components/connections-table'
import { ConnDetail } from '@/components/conn-detail'
import { NodeDetail } from '@/components/node-detail'
import { ContractExplorer } from '@/components/contract-explorer'
import { LiveFeed } from '@/components/live-feed'
import { CollectionsExplorer } from '@/components/collections-explorer'
import { SettingsPage } from '@/components/settings-page'
import { ResourcesPage } from '@/components/resources-page'
import { PluginsPage } from '@/components/plugins-page'
import { StatusDot } from '@/components/status-dot'
import { BrandMark } from '@/components/brand-mark'
import { ConnectionState, DisconnectedBanner } from '@/components/connection-state'
import { QueuesPage } from '@/components/queues-page'
import { ShortcutsSheet } from '@/components/shortcuts-sheet'
import { endpointHost } from '@/lib/endpoint'
import {
  formatHighlight,
  formatRoute,
  parseHighlight,
  type RouteParams,
  type View,
} from '@/lib/navigation'
import { digitForView, FEED_SHORTCUTS, viewForDigit, viewShortcut } from '@/lib/shortcuts'
import { queueLensActive } from '@/lib/queue'
import { version } from '../package.json'
import { matchesHighlight, rolesOf, roomsOf } from '@/lib/topology'
import { connectedUsers } from '@/lib/identity'
import { rememberEndpoint, savedCredentials, savedUrl, saveConnection } from '@/lib/saved-connection'
import { transportsOf } from '@/lib/transport'
import { cn, plural } from '@/lib/utils'

type NavItem = { id: View; label: string; icon: typeof Network }

const NAV: NavItem[] = [
  { id: 'topology', label: 'Topology', icon: Network },
  { id: 'contract', label: 'Contract', icon: FileText },
  { id: 'collections', label: 'Collections', icon: Table2 },
  { id: 'queues', label: 'Queues', icon: ListTodo },
  { id: 'connections', label: 'Connections', icon: Boxes },
  { id: 'feed', label: 'Live feed', icon: Radio },
  { id: 'plugins', label: 'Plugins', icon: Blocks },
]
const NAV_BOTTOM: NavItem[] = [
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'resources', label: 'Resources', icon: LibraryBig },
]

const DEFAULT_URL = 'ws://localhost:3000'

function seedUrl(): string {
  // precedence: explicit ?url= deep-link → user's saved choice → launcher default → built-in default
  const fromQuery = new URLSearchParams(window.location.search).get('url')
  if (fromQuery) return fromQuery
  const stored = savedUrl()
  if (stored) return stored
  const injected = (window as { __CC_DEFAULT_URL__?: string }).__CC_DEFAULT_URL__
  if (injected) return injected
  return DEFAULT_URL
}

/** Collapses to an icon under 1100px; the label stays in the accessible name and the tooltip. */
function NavLink({
  item,
  href,
  active,
  digit,
}: {
  item: NavItem
  href: string
  active: boolean
  digit?: string
}): React.JSX.Element {
  return (
    <a
      href={href}
      aria-current={active ? 'page' : undefined}
      aria-keyshortcuts={digit}
      title={digit ? `${item.label} (press ${digit})` : item.label}
      className={cn(
        'group flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
        active
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
      )}
    >
      <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="max-[1100px]:sr-only">{item.label}</span>
      {digit ? (
        <kbd
          aria-hidden="true"
          className="ml-auto font-mono text-xs text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 max-[1100px]:hidden"
        >
          {digit}
        </kbd>
      ) : null}
    </a>
  )
}

export default function App(): React.JSX.Element {
  const [url, setUrl] = React.useState(seedUrl)
  const [credentials, setCredentials] = React.useState(() => savedCredentials(url))
  const { view, params } = useRoute()
  const [reconnect, setReconnect] = React.useState(0)
  const { client, status, authReason } = useInspector(url, credentials, reconnect)
  const cluster = useCluster(url, client, status)
  const { topology, connections, contract, node: nodeView } = cluster

  React.useEffect(() => {
    if (cluster.loaded) rememberEndpoint(cluster.url)
  }, [cluster.loaded, cluster.url])

  const [dismissedError, setDismissedError] = React.useState<string | null>(null)
  const [showShortcuts, setShowShortcuts] = React.useState(false)
  const [lensOpen, setLensOpen] = React.useState(false)

  // Each view is left as it was: its nav link goes back to the selection and filters it had.
  const lastParams = React.useRef(new Map<View, RouteParams>())
  const helpView = React.useRef<View>()
  React.useEffect(() => {
    lastParams.current.set(view, params)
    if (view !== 'resources') helpView.current = view
  }, [view, params])

  const connect = React.useCallback(
    (next: string, nextCredentials: InspectorCredentials, remember: boolean) => {
      if (next !== url) {
        // ids from the old server mean nothing on the new one, and a leftover ?url= would undo this on refresh
        lastParams.current.clear()
        const location = new URL(window.location.href)
        location.searchParams.delete('url')
        window.history.replaceState(null, '', location)
        navigate({ view }, { replace: true })
      }
      setUrl(next)
      setCredentials(nextCredentials)
      setReconnect((n) => n + 1)
      saveConnection(next, nextCredentials, remember)
    },
    [url, view],
  )
  const retry = React.useCallback(() => setReconnect((n) => n + 1), [])
  const openSettings = React.useCallback(() => navigate({ view: 'settings' }), [])

  const highlight = React.useMemo(() => parseHighlight(params.highlight), [params.highlight])
  const selectedConnId = params.conn ?? null
  const selectedNodeId = params.node ?? null
  const detailOpen = selectedConnId !== null || selectedNodeId !== null
  const closeDetail = React.useCallback(() => setRouteParams({ conn: undefined, node: undefined }, { push: true }), [])
  const clearHighlight = React.useCallback(() => setRouteParams({ highlight: undefined }), [])
  const selectConn = React.useCallback(
    (id: string) => setRouteParams({ conn: id, node: undefined }, { push: true }),
    [],
  )

  // Topology node selection: a conn opens the shared ConnDetail panel; a server opens NodeDetail. Only one
  // detail is ever open, and the bus node (clusters only) has nothing to inspect.
  const onTopoSelect = React.useCallback(
    (sel: { id: string; kind: 'bus' | 'server' | 'conn' } | null) => {
      if (sel?.kind === 'conn') selectConn(sel.id)
      else if (sel?.kind === 'server') setRouteParams({ node: sel.id, conn: undefined }, { push: true })
      else closeDetail()
    },
    [selectConn, closeDetail],
  )

  const mainNav = React.useMemo(
    () => (queueLensActive(contract) ? NAV : NAV.filter((item) => item.id !== 'queues')),
    [contract],
  )
  const visibleNav = React.useMemo(() => [...mainNav, ...NAV_BOTTOM], [mainNav])

  const hrefFor = React.useCallback(
    (id: View) => formatRoute({ view: id, params: id === view ? params : lastParams.current.get(id) }),
    [view, params],
  )

  // Keyboard: digits switch views, `/` focuses the filter, `?` toggles the shortcuts sheet.
  // Ignored while typing; inside a dialog only `?` works.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest('input,textarea,select,[contenteditable="true"]')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '?') {
        e.preventDefault()
        setShowShortcuts((shown) => !shown)
        return
      }
      if (target?.closest('[role="dialog"]')) return
      if (e.key === '/') {
        const inputs = [...document.querySelectorAll<HTMLInputElement>('main input:not([type="range"])')]
        const input = inputs.find((candidate) => candidate.checkVisibility())
        if (input) {
          e.preventDefault()
          input.focus()
        }
        return
      }
      const next = viewForDigit(visibleNav, e.key)
      if (next) navigate({ view: next, params: next === view ? params : lastParams.current.get(next) })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visibleNav, view, params])

  // Re-render on a slow cadence so relative "· 3m ago" durations keep ticking on an idle feed.
  const [, tickNow] = React.useState(0)
  React.useEffect(() => {
    const id = setInterval(() => tickNow((n) => n + 1), 15_000)
    return () => clearInterval(id)
  }, [])

  const directory = useDirectory(cluster.client, contract, connections)
  const feedView = useFeedView(cluster, directory)
  const events = React.useMemo(() => cluster.feed.entries.map(({ envelope }) => envelope), [cluster.feed])
  const users = React.useMemo(() => connectedUsers(connections, directory), [connections, directory])

  const totalConns = topology.reduce((sum, n) => sum + n.connections, 0)
  const roles = React.useMemo(() => rolesOf(connections), [connections])
  const rooms = React.useMemo(() => roomsOf(connections), [connections])
  const transports = React.useMemo(() => transportsOf(connections), [connections])

  // a highlight that matches nothing any more would leave the whole graph dimmed
  const highlightIsGone =
    highlight !== null && cluster.current && !connections.some((connection) => matchesHighlight(connection, highlight))
  React.useEffect(() => {
    if (highlightIsGone) setRouteParams({ highlight: undefined })
  }, [highlightIsGone])

  const activeItem = [...NAV, ...NAV_BOTTOM].find((item) => item.id === view)!
  const host = endpointHost(url)
  React.useEffect(() => {
    document.title = `${activeItem.label} · ${host} · super-line`
  }, [activeItem.label, host])

  // Settings/Resources need no connection; the data views show a diagnostic state until something has loaded,
  // and after that keep their data through a drop.
  const isDataView = view !== 'settings' && view !== 'resources'
  const showState = isDataView && (!cluster.loaded || (cluster.current && topology.length === 0 && !nodeView))
  const isStale = isDataView && cluster.loaded && !cluster.current
  const countsCurrent = cluster.current && !cluster.errors.topology

  const loadError = Object.values(cluster.errors).find((message) => message !== undefined)
  const showLoadError = isDataView && status === 'open' && loadError !== undefined && loadError !== dismissedError

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <aside className="flex w-56 shrink-0 flex-col overflow-y-auto border-r bg-card/40 max-[1100px]:w-14">
        <div className="flex items-center gap-2.5 px-4 py-4 max-[1100px]:justify-center max-[1100px]:px-0">
          <BrandMark status={status} className="h-6 w-11 max-[1100px]:w-9" />
          <div className="leading-none max-[1100px]:hidden">
            <div className="text-[15px] font-bold tracking-tight">
              super-<span className="text-primary">line</span>
            </div>
            <div className="mt-1 text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
              Control Center
            </div>
          </div>
        </div>
        <nav aria-label="Views" className="flex flex-col gap-1 px-2">
          {mainNav.map((item) => (
            <NavLink
              key={item.id}
              item={item}
              href={hrefFor(item.id)}
              active={view === item.id}
              digit={digitForView(visibleNav, item.id)}
            />
          ))}
        </nav>
        <nav aria-label="Settings and help" className="mt-auto flex flex-col gap-1 border-t px-2 py-2">
          {NAV_BOTTOM.map((item) => (
            <NavLink
              key={item.id}
              item={item}
              href={hrefFor(item.id)}
              active={view === item.id}
              digit={digitForView(visibleNav, item.id)}
            />
          ))}
          <button
            type="button"
            onClick={() => setShowShortcuts(true)}
            aria-haspopup="dialog"
            aria-keyshortcuts="?"
            title="Shortcuts (press ?)"
            className="group flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            <Keyboard className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="max-[1100px]:sr-only">Shortcuts</span>
            <kbd aria-hidden="true" className="ml-auto font-mono text-xs max-[1100px]:hidden">
              ?
            </kbd>
          </button>
        </nav>
        <div className="px-4 py-3 text-xs text-muted-foreground max-[1100px]:px-0 max-[1100px]:text-center">
          v{version}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex shrink-0 items-center gap-2 text-sm">
            <activeItem.icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <h1 className="font-semibold">{activeItem.label}</h1>
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <a
              href={formatRoute({ view: 'settings' })}
              title={`Inspecting ${host}. Change it in Settings`}
              className="min-w-0 truncate rounded font-mono text-xs text-muted-foreground hover:text-foreground"
            >
              {host}
            </a>
            <span role="status" className="flex shrink-0">
              <StatusDot status={status} />
            </span>
            <Badge variant="muted" className="shrink-0">
              {countsCurrent ? plural(topology.length, 'node') : '— nodes'}
            </Badge>
            <Badge variant="muted" className="shrink-0">
              {countsCurrent ? plural(totalConns, 'connection') : '— connections'}
            </Badge>
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {isDataView && cluster.loaded && status !== 'open' ? (
            <DisconnectedBanner
              status={status}
              lostAt={cluster.lostAt}
              authReason={authReason}
              onRetry={retry}
              onOpenSettings={openSettings}
            />
          ) : null}
          {showLoadError ? (
            <Banner
              icon={TriangleAlert}
              actions={
                <>
                  <Button size="xs" variant="ghost" onClick={retry}>
                    Retry
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setDismissedError(loadError)}
                    aria-label="Dismiss error"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </>
              }
            >
              Inspector request failed: {loadError}
            </Banner>
          ) : null}

          <div className={cn('relative flex min-h-0 flex-1', isStale && 'cc-stale')}>
            {showState ? (
              <div className="min-w-0 flex-1">
                <ConnectionState
                  status={status === 'open' && !cluster.current ? 'connecting' : status}
                  url={url}
                  authReason={authReason}
                  onRetry={retry}
                  onOpenSettings={openSettings}
                />
              </div>
            ) : view === 'topology' ? (
              // The lens folds where a two-node graph would be cut off: 224 rail + 240 lens + 851 graph, + 416 panel.
              <div className="flex min-h-0 min-w-0 flex-1">
                <div className="relative min-w-0 flex-1">
                  <TopologyGraph
                    topology={topology}
                    connections={connections}
                    node={nodeView}
                    feed={cluster.feed}
                    live={cluster.current}
                    highlight={highlight}
                    directory={directory}
                    selectedId={selectedConnId ?? selectedNodeId}
                    onSelect={onTopoSelect}
                    onClearHighlight={clearHighlight}
                  />
                  <button
                    type="button"
                    onClick={() => setLensOpen((open) => !open)}
                    aria-expanded={lensOpen}
                    aria-controls="topology-lens"
                    className={cn(
                      'absolute right-3 top-3 z-[5] inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs hover:bg-accent',
                      detailOpen ? 'min-[1735px]:hidden' : 'min-[1320px]:hidden',
                    )}
                  >
                    <PanelRight className="h-3.5 w-3.5" aria-hidden="true" />
                    {lensOpen ? 'Hide lens' : 'Lens'}
                  </button>
                </div>
                <div
                  id="topology-lens"
                  className={cn(
                    'flex min-h-0',
                    !lensOpen && (detailOpen ? 'max-[1735px]:hidden' : 'max-[1320px]:hidden'),
                  )}
                >
                  <RoomLens
                    roles={roles}
                    rooms={rooms}
                    topics={nodeView?.topics ?? []}
                    inspectedNodeName={nodeView?.nodeName}
                    transports={transports}
                    users={users}
                    selected={highlight}
                    onSelect={(next) => setRouteParams({ highlight: formatHighlight(next) })}
                  />
                </div>
              </div>
            ) : (
              <div className="min-h-0 min-w-0 flex-1 overflow-auto p-4">
                {view === 'connections' && (
                  <ConnectionsTable
                    connections={connections}
                    topology={topology}
                    directory={directory}
                    selectedId={selectedConnId}
                    onSelect={selectConn}
                  />
                )}
                {view === 'contract' &&
                  (contract ? (
                    <ContractExplorer contract={contract} />
                  ) : (
                    <p className="text-sm text-muted-foreground">No contract.</p>
                  ))}
                {view === 'plugins' && <PluginsPage contract={contract} />}
                {view === 'collections' && <CollectionsExplorer client={cluster.client} contract={contract} />}
                {view === 'feed' && <LiveFeed {...feedView} connections={connections} topology={topology} />}
                {view === 'queues' &&
                  (contract && !queueLensActive(contract) ? (
                    <p className="text-sm text-muted-foreground">This server does not run the queue plugin.</p>
                  ) : (
                    <QueuesPage client={cluster.client} />
                  ))}
                {view === 'settings' && (
                  <SettingsPage
                    url={url}
                    credentials={credentials}
                    status={status}
                    authReason={authReason}
                    onConnect={connect}
                  />
                )}
                {view === 'resources' && <ResourcesPage from={helpView.current} />}
              </div>
            )}

            {!showState && (view === 'connections' || view === 'topology') && (
              <ConnDetail
                client={cluster.client}
                connId={selectedConnId}
                connections={connections}
                feed={events}
                inspectedNode={nodeView}
                directory={directory}
                onClose={closeDetail}
              />
            )}
            {!showState && view === 'topology' && (
              <NodeDetail
                nodeId={selectedConnId ? null : selectedNodeId}
                topology={topology}
                node={nodeView}
                connections={connections}
                directory={directory}
                onClose={closeDetail}
                onSelectConn={selectConn}
              />
            )}
          </div>
        </main>
      </div>
      {showShortcuts ? (
        <ShortcutsSheet
          shortcuts={[viewShortcut(visibleNav), ...SHORTCUTS, ...FEED_SHORTCUTS]}
          onClose={() => setShowShortcuts(false)}
        />
      ) : null}
    </div>
  )
}

const SHORTCUTS = [
  { keys: '/', label: 'Focus the filter' },
  { keys: 'Esc', label: 'Close a menu, a panel or this sheet, or clear a highlight' },
  { keys: '?', label: 'Toggle this sheet' },
]
