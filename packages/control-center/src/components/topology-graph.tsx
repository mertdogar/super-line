import * as React from 'react'
import {
  Background,
  ConnectionMode,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { X } from 'lucide-react'
import type { ConnDescriptor, NodeStat, NodeView } from '@super-line/core'
import {
  BUS_ID,
  RENDER_CAP,
  buildGraph,
  graphBounds,
  matchesHighlight,
  viewportShowing,
  type GraphNode,
  type Highlight,
} from '@/lib/topology'
import {
  ACTIVE_WINDOW_MS,
  ERROR_WINDOW_MS,
  RATE_WINDOW_MS,
  formatRate,
  sameTraffic,
  trafficOf,
  type Traffic,
} from '@/lib/traffic'
import type { Feed } from '@/lib/feed-buffer'
import { connLabel, displayNameOf, shortId, type Directory } from '@/lib/identity'
import {
  FAMILY_LABELS,
  familyShort,
  transportColor,
  transportFamily,
  transportsOf,
  type TransportFamily,
} from '@/lib/transport'
import { cn, plural } from '@/lib/utils'

/**
 * At the smallest zoom the 13px labels are 12px on screen. A bigger graph runs off the canvas instead.
 * The bottom strip is for the zoom buttons and the note.
 */
const FIT_OPTIONS = { padding: { x: '8px', top: '8px', bottom: '48px' }, minZoom: 12 / 13, maxZoom: 1.25 } as const

type ServerData = { server: GraphNode; selected: boolean; eventsPerSecond?: number; errors: number }
type ConnData = {
  title: string
  subtitle: string
  transport?: string
  tagWire: boolean
  selected: boolean
  highlighted: boolean
}

const BOX_CLASS =
  'flex h-full flex-col justify-center rounded-md border bg-card px-2.5 text-[13px] leading-tight text-foreground'

const BusNode = (): React.JSX.Element => (
  <div className="flex h-full items-center justify-center rounded-full border bg-card text-[13px] font-medium">
    <LineEnds />
    Bus
  </div>
)

function ServerNode({ data }: NodeProps<Node<ServerData>>): React.JSX.Element {
  const { server, selected, eventsPerSecond, errors } = data
  return (
    <div className={cn(BOX_CLASS, 'gap-0.5', selected && 'ring-2 ring-primary')}>
      <LineEnds />
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-semibold" title={server.label}>
          {server.label}
        </span>
        {!server.alive ? (
          <span className="text-destructive">dead</span>
        ) : server.inspected ? (
          <span className="text-muted-foreground" title="The Control Center is connected to this node">
            inspected
          </span>
        ) : null}
      </div>
      <div className="truncate text-muted-foreground">
        {(server.wireCount ?? 0) > 1 ? server.breakdown : plural(server.connCount ?? 0, 'connection')}
      </div>
      <div className="flex justify-between gap-2 whitespace-nowrap tabular-nums text-muted-foreground">
        <span>{eventsPerSecond === undefined ? '— events/s' : `${formatRate(eventsPerSecond)} events/s`}</span>
        {errors > 0 ? <span className="font-medium text-destructive">{plural(errors, 'error')}</span> : null}
      </div>
    </div>
  )
}

function ConnNode({ data }: NodeProps<Node<ConnData>>): React.JSX.Element {
  const { title, subtitle, transport, tagWire, selected, highlighted } = data
  const family = transportFamily(transport)
  return (
    <div className={cn(BOX_CLASS, selected ? 'ring-2 ring-primary' : highlighted && 'ring-1 ring-primary')}>
      <LineEnds />
      <div className="flex items-center gap-1.5">
        <span className="flex-1 truncate font-medium" title={title}>
          {title}
        </span>
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ background: transportColor(transport) }}
          title={FAMILY_LABELS[family]}
        />
        {tagWire ? <span className="text-muted-foreground">{familyShort(family)}</span> : null}
      </div>
      <div className="truncate text-muted-foreground">{subtitle}</div>
    </div>
  )
}

/** Where lines attach. In loose mode a source handle also takes the end of a line. */
const LineEnds = (): React.JSX.Element => (
  <>
    <Handle type="source" id="left" position={Position.Left} />
    <Handle type="source" id="right" position={Position.Right} />
  </>
)

const NODE_TYPES = { bus: BusNode, server: ServerNode, conn: ConnNode }

/** The size is known up front, so React Flow does not hide a changed node until it has measured it. */
function flowNode<Data extends Record<string, unknown>>(
  { id, kind, x, y, width, height }: GraphNode,
  data: Data,
  extra: Partial<Node<Data>>,
): Node<Data> {
  return { id, type: kind, position: { x, y }, width, height, measured: { width, height }, data, ...extra }
}

const A11Y_LABELS = { 'node.a11yDescription.default': 'Press Enter or Space to open its details.' }

const subscribeReducedMotion = (onChange: () => void): (() => void) => {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)')
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const prefersReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Recomputed twice a second rather than per event, and also while nothing arrives, so rates and lines settle. */
function useTraffic(feed: Feed, connections: ConnDescriptor[]): Traffic {
  const latest = React.useRef({ feed, connections })
  React.useEffect(() => {
    latest.current = { feed, connections }
  })
  const [traffic, setTraffic] = React.useState(() => trafficOf(feed, connections, Date.now()))
  React.useEffect(() => {
    const timer = setInterval(() => {
      const next = trafficOf(latest.current.feed, latest.current.connections, Date.now())
      setTraffic((previous) => (sameTraffic(previous, next) ? previous : next))
    }, 500)
    return () => clearInterval(timer)
  }, [])
  return traffic
}

/** Keeps the graph fitted until the user pans or zooms, and the selected node on screen always. */
function ViewportKeeper({
  nodes,
  selectedId,
  movedByUser,
}: {
  nodes: GraphNode[]
  selectedId: string | null
  movedByUser: React.RefObject<boolean>
}): null {
  const { fitView, getViewport, setViewport } = useReactFlow()
  const width = useStore((state) => state.width)
  const height = useStore((state) => state.height)
  const bounds = JSON.stringify(graphBounds(nodes))

  const showSelected = React.useCallback(() => {
    const selected = nodes.find((node) => node.id === selectedId)
    if (!selected || width === 0) return
    const viewport = getViewport()
    const showing = viewportShowing(selected, viewport, { width, height })
    if (showing !== viewport) void setViewport(showing)
  }, [nodes, selectedId, width, height, getViewport, setViewport])
  const latestShowSelected = React.useRef(showSelected)
  React.useEffect(() => {
    latestShowSelected.current = showSelected
  })

  React.useEffect(() => {
    if (width === 0 || height === 0) return
    if (movedByUser.current) latestShowSelected.current()
    else void fitView(FIT_OPTIONS).then(() => latestShowSelected.current())
  }, [bounds, width, height, fitView, movedByUser])
  React.useEffect(() => latestShowSelected.current(), [selectedId])
  return null
}

function highlightText({ kind, value }: Highlight, directory: Directory): string {
  if (kind === 'user') return displayNameOf(directory, value) ?? shortId(value)
  if (kind === 'transport') return FAMILY_LABELS[value as TransportFamily] ?? value
  return value
}

export function TopologyGraph({
  topology,
  connections,
  node,
  feed,
  live,
  highlight,
  directory,
  selectedId,
  onSelect,
  onClearHighlight,
}: {
  topology: NodeStat[]
  connections: ConnDescriptor[]
  node: NodeView | null
  feed: Feed
  /** False while the inspector is disconnected: there is no traffic to report then, not zero traffic. */
  live: boolean
  highlight: Highlight | null
  directory: Directory
  selectedId: string | null
  onSelect: (selection: { id: string; kind: GraphNode['kind'] } | null) => void
  onClearHighlight: () => void
}): React.JSX.Element {
  const reducedMotion = React.useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion)
  const traffic = useTraffic(feed, connections)
  const movedByUser = React.useRef(false)

  const graph = React.useMemo(() => buildGraph(topology, connections, node), [topology, connections, node])

  const connNodes = React.useMemo(() => {
    const tagWire = transportsOf(connections).length > 1
    return graph.nodes.flatMap((graphNode) => {
      const { connection } = graphNode
      if (!connection) return []
      const { title, subtitle } = connLabel(connection, directory)
      const highlighted = highlight !== null && matchesHighlight(connection, highlight)
      const selected = connection.id === selectedId
      const data: ConnData = {
        title,
        subtitle,
        transport: connection.transport,
        tagWire,
        selected,
        highlighted,
      }
      return flowNode(graphNode, data, {
        ariaRole: 'button',
        ariaLabel: `Connection ${title}, ${subtitle}`,
        domAttributes: { 'aria-pressed': selected },
        className: cn('cc-node rounded-md', highlight && !highlighted && 'opacity-30'),
      })
    })
  }, [graph, connections, directory, highlight, selectedId])

  const hubNodes = React.useMemo(
    () =>
      graph.nodes.flatMap((graphNode) => {
        if (graphNode.kind === 'bus') return flowNode(graphNode, {}, { focusable: false })
        if (graphNode.kind !== 'server') return []
        const counts = traffic.servers.get(graphNode.id)
        const selected = graphNode.id === selectedId
        const errors = counts?.errors ?? 0
        const data: ServerData = {
          server: graphNode,
          selected,
          eventsPerSecond: live ? (counts?.eventsPerSecond ?? 0) : undefined,
          errors,
        }
        return flowNode(graphNode, data, {
          ariaRole: 'button',
          ariaLabel: [
            `Node ${graphNode.label}`,
            plural(graphNode.connCount ?? 0, 'connection'),
            ...(errors > 0 ? [plural(errors, 'error')] : []),
            ...(graphNode.alive ? [] : ['dead']),
            ...(graphNode.inspected ? ['inspected'] : []),
          ].join(', '),
          domAttributes: { 'aria-pressed': selected },
          className: 'cc-node rounded-md',
        })
      }),
    [graph, traffic, live, selectedId],
  )
  const nodes = React.useMemo<Node[]>(() => [...hubNodes, ...connNodes], [hubNodes, connNodes])

  // both looks of a line are built once, so an event re-renders only the lines it touches
  const lines = React.useMemo(() => {
    const dimmed = new Set(
      connNodes.filter((connNode) => highlight && !connNode.data.highlighted).map((connNode) => connNode.id),
    )
    return graph.edges.map(({ id, source, sourceSide, target, targetSide, kind }) => {
      const quiet: Edge = {
        id,
        source,
        target,
        sourceHandle: sourceSide,
        targetHandle: targetSide,
        type: 'straight',
        style: { stroke: 'var(--graph-edge)', strokeOpacity: dimmed.has(source) ? 0.3 : 1 },
      }
      const active: Edge = {
        ...quiet,
        animated: !reducedMotion,
        style: { ...quiet.style, stroke: 'var(--color-primary)', strokeWidth: 1.5 },
      }
      return { source, isBus: kind === 'bus', quiet, active }
    })
  }, [graph, connNodes, highlight, reducedMotion])
  const edges = React.useMemo(
    () =>
      lines.map(({ source, isBus, quiet, active }) =>
        live && (isBus ? traffic.activeServers : traffic.activeConnections).has(source) ? active : quiet,
      ),
    [lines, traffic, live],
  )

  const select = (id: string): void => {
    const kind = graph.nodes.find((graphNode) => graphNode.id === id)?.kind
    if (kind && id !== BUS_ID) onSelect({ id, kind })
  }

  return (
    <div
      className="relative h-full w-full"
      onKeyDown={(event) => {
        const id = (event.target as HTMLElement).dataset.id
        if (!id || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        select(id)
      }}
    >
      <ReactFlow
        aria-label="Cluster graph"
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={FIT_OPTIONS}
        minZoom={0.1}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        edgesFocusable={false}
        connectionMode={ConnectionMode.Loose}
        ariaLabelConfig={A11Y_LABELS}
        onMove={(event) => {
          if (event) movedByUser.current = true
        }}
        onNodeClick={(_, { id }) => select(id)}
        onPaneClick={() => onSelect(null)}
      >
        <ViewportKeeper nodes={graph.nodes} selectedId={selectedId} movedByUser={movedByUser} />
        <Background color="var(--graph-grid)" gap={20} />
        <Controls
          orientation="horizontal"
          showInteractive={false}
          fitViewOptions={FIT_OPTIONS}
          onZoomIn={() => (movedByUser.current = true)}
          onZoomOut={() => (movedByUser.current = true)}
          onFitView={() => (movedByUser.current = false)}
        />
        <Panel position="top-left" className="flex max-w-[calc(100%-7rem)] flex-col items-start gap-2 text-xs">
          {highlight ? (
            <div className="flex max-w-full items-center gap-2 rounded-md border bg-card py-1 pl-2.5 pr-1">
              <span className="min-w-0 truncate" role="status">
                <span className="text-muted-foreground">Highlighting {highlight.kind}</span>{' '}
                <span className="font-medium">{highlightText(highlight, directory)}</span>
              </span>
              <button
                type="button"
                onClick={onClearHighlight}
                aria-keyshortcuts="Escape"
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Clear highlight
              </button>
            </div>
          ) : null}
          {graph.truncated > 0 ? (
            <div className="rounded-md border bg-card px-2.5 py-1 text-muted-foreground">
              Showing {RENDER_CAP} of {connections.length} connections. The Connections page lists them all.
            </div>
          ) : null}
        </Panel>
        <Panel
          position="bottom-center"
          className="w-max max-w-[calc(100%-8rem)] rounded-md bg-background px-2 text-center text-xs text-muted-foreground"
        >
          A bright line carried an event in the last {ACTIVE_WINDOW_MS / 1000} s. Events/s cover the last{' '}
          {RATE_WINDOW_MS / 1000} s, errors the last {ERROR_WINDOW_MS / 1000} s.
        </Panel>
      </ReactFlow>
    </div>
  )
}
