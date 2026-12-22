import type { ConnDescriptor, NodeStat, NodeView } from '@super-line/core'
import { breakdownLabel, transportFamily, transportsOf } from './transport'

/** A single active highlight in the topology lens — one dimension at a time. */
export type Highlight = { kind: 'role' | 'transport' | 'user' | 'room'; value: string }

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** `x` and `y` are the top left corner. */
export interface GraphNode extends Rect {
  id: string
  kind: 'bus' | 'server' | 'conn'
  label: string
  alive?: boolean
  connCount?: number
  /** The node the Control Center is connected to. */
  inspected?: boolean
  /** server nodes: per-node wire breakdown, e.g. `'3 ws / 2 http'`. */
  breakdown?: string
  /** server nodes: how many wires `breakdown` names. */
  wireCount?: number
  connection?: ConnDescriptor
}

type Side = 'left' | 'right'

/** A straight line between the middles of the two facing sides. */
export interface GraphEdge {
  id: string
  source: string
  sourceSide: Side
  target: string
  targetSide: Side
  kind: 'conn' | 'bus'
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** Connections dropped past the soft render cap. */
  truncated: number
}

export const BUS_ID = '__bus'
export const RENDER_CAP = 500

const BUS_SIZE = { width: 84, height: 36 }
const SERVER_SIZE = { width: 188, height: 76 }
const CONN_SIZE = { width: 156, height: 46 }
/** Room for the lines, kept short: the width of a two-node graph sets the breakpoints of the lens in App.tsx. */
const BUS_LINE_GAP = 28
const CONN_LINE_GAP = 38
const COLUMN_PITCH = CONN_SIZE.width + 16
const ROW_PITCH = CONN_SIZE.height + 10
const CLUSTER_GAP = 44
const MIN_ROWS = 12

const compareText = (first: string, second: string): number =>
  first.localeCompare(second, undefined, { numeric: true })

/** One column while it fits a screen, then roughly a square. */
const rowsFor = (count: number): number =>
  Math.min(count, Math.max(MIN_ROWS, Math.ceil(Math.sqrt((count * COLUMN_PITCH) / ROW_PITCH))))

const heightFor = (count: number): number => rowsFor(count) * ROW_PITCH - (ROW_PITCH - CONN_SIZE.height)

/** A server's connections, in columns that grow away from it on one side. */
function placeConnections(connections: ConnDescriptor[], server: GraphNode, side: Side): Graph {
  const rows = rowsFor(connections.length)
  const top = server.y + server.height / 2 - heightFor(connections.length) / 2
  const nodes = connections.map((connection, i): GraphNode => {
    const outward = CONN_LINE_GAP + Math.floor(i / rows) * COLUMN_PITCH
    return {
      ...CONN_SIZE,
      id: connection.id,
      kind: 'conn',
      x: side === 'right' ? server.x + server.width + outward : server.x - outward - CONN_SIZE.width,
      y: top + (i % rows) * ROW_PITCH,
      label: connection.role,
      connection,
    }
  })
  const edges = nodes.map(
    ({ id }): GraphEdge => ({
      id: `e-${id}`,
      source: id,
      sourceSide: side === 'right' ? 'left' : 'right',
      target: server.id,
      targetSide: side,
      kind: 'conn',
    }),
  )
  return { nodes, edges, truncated: 0 }
}

/**
 * The bus (Adapter) in the middle, server nodes in a column on each side of it, and each server's connections
 * on its far side, so no line crosses another server's cluster. A single node has no bus and spreads its
 * connections to both sides. Connections beyond {@link RENDER_CAP} are dropped (reported as `truncated`).
 */
export function buildGraph(topology: NodeStat[], connections: ConnDescriptor[], node: NodeView | null): Graph {
  const statByNode = new Map(topology.map((stat) => [stat.nodeId, stat]))
  const nameByNode = new Map(topology.map((stat) => [stat.nodeId, stat.nodeName]))
  if (node && !nameByNode.has(node.nodeId)) nameByNode.set(node.nodeId, node.nodeName)
  // in a fixed order, so a refresh that lists the same cluster in another order moves nothing
  const servers = [...nameByNode].sort(
    ([firstId, firstName], [secondId, secondName]) =>
      compareText(firstName, secondName) || compareText(firstId, secondId),
  )

  const capped = connections.slice(0, RENDER_CAP)
  const connectionsByNode = new Map<string, ConnDescriptor[]>(servers.map(([id]) => [id, []]))
  for (const connection of capped) connectionsByNode.get(connection.nodeId)?.push(connection)
  for (const held of connectionsByNode.values())
    held.sort((first, second) => first.connectedAt - second.connectedAt || compareText(first.id, second.id))

  const graph: Graph = { nodes: [], edges: [], truncated: connections.length - capped.length }
  const add = ({ nodes, edges }: Graph): void => {
    graph.nodes.push(...nodes)
    graph.edges.push(...edges)
  }
  const serverNode = ([id, label]: [string, string], x: number, y: number): GraphNode => {
    const stat = statByNode.get(id)
    const held = connectionsByNode.get(id)!
    return {
      ...SERVER_SIZE,
      id,
      kind: 'server',
      x,
      y,
      label,
      alive: stat?.alive ?? true,
      connCount: stat?.connections ?? held.length,
      inspected: node?.nodeId === id,
      breakdown: breakdownLabel(held),
      wireCount: transportsOf(held).length,
    }
  }

  if (servers.length === 1) {
    const server = serverNode(servers[0]!, -SERVER_SIZE.width / 2, -SERVER_SIZE.height / 2)
    const held = connectionsByNode.get(server.id)!
    graph.nodes.push(server)
    add(placeConnections(held.filter((_, i) => i % 2 === 0), server, 'right'))
    add(placeConnections(held.filter((_, i) => i % 2 === 1), server, 'left'))
    return graph
  }
  if (servers.length === 0) return graph

  graph.nodes.push({
    ...BUS_SIZE,
    id: BUS_ID,
    kind: 'bus',
    x: -BUS_SIZE.width / 2,
    y: -BUS_SIZE.height / 2,
    label: 'Bus',
  })
  for (const side of ['left', 'right'] as const) {
    const onSide = servers.filter((_, i) => (i % 2 === 0) === (side === 'left'))
    const heights = onSide.map(([id]) =>
      Math.max(SERVER_SIZE.height, heightFor(connectionsByNode.get(id)!.length)),
    )
    const inner = BUS_SIZE.width / 2 + BUS_LINE_GAP
    let top = -(heights.reduce((sum, height) => sum + height + CLUSTER_GAP, -CLUSTER_GAP) / 2)
    for (const [i, entry] of onSide.entries()) {
      const server = serverNode(
        entry,
        side === 'right' ? inner : -inner - SERVER_SIZE.width,
        top + (heights[i]! - SERVER_SIZE.height) / 2,
      )
      top += heights[i]! + CLUSTER_GAP
      graph.nodes.push(server)
      graph.edges.push({
        id: `e-bus-${server.id}`,
        source: server.id,
        sourceSide: side === 'right' ? 'left' : 'right',
        target: BUS_ID,
        targetSide: side,
        kind: 'bus',
      })
      add(placeConnections(connectionsByNode.get(server.id)!, server, side))
    }
  }
  return graph
}

export function graphBounds(nodes: readonly Rect[]): Rect {
  const x = Math.min(...nodes.map((node) => node.x))
  const y = Math.min(...nodes.map((node) => node.y))
  return {
    x,
    y,
    width: Math.max(...nodes.map((node) => node.x + node.width)) - x,
    height: Math.max(...nodes.map((node) => node.y + node.height)) - y,
  }
}

interface Viewport {
  x: number
  y: number
  zoom: number
}

const VIEW_MARGIN = 16

/** The viewport moved just enough to show the whole node, or `viewport` itself when it already does. */
export function viewportShowing(
  rect: Rect,
  viewport: Viewport,
  size: { width: number; height: number },
): Viewport {
  const offsetFor = (start: number, length: number, offset: number, available: number): number => {
    const from = start * viewport.zoom + offset
    const to = from + length * viewport.zoom
    if (from >= 0 && to <= available) return offset
    // a node bigger than the view shows its start
    const isPastEnd = from >= 0 && to - from <= available
    return offset + (isPastEnd ? available - VIEW_MARGIN - to : VIEW_MARGIN - from)
  }
  const x = offsetFor(rect.x, rect.width, viewport.x, size.width)
  const y = offsetFor(rect.y, rect.height, viewport.y, size.height)
  return x === viewport.x && y === viewport.y ? viewport : { x, y, zoom: viewport.zoom }
}

export function matchesHighlight(connection: ConnDescriptor, { kind, value }: Highlight): boolean {
  switch (kind) {
    case 'role':
      return connection.role === value
    case 'transport':
      return transportFamily(connection.transport) === value
    case 'user':
      return connection.userId === value
    case 'room':
      return connection.rooms.includes(value)
  }
}

export function rolesOf(connections: readonly ConnDescriptor[]): { role: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const { role } of connections) counts.set(role, (counts.get(role) ?? 0) + 1)
  return [...counts].map(([role, count]) => ({ role, count })).sort((a, b) => a.role.localeCompare(b.role))
}

/** All rooms present across the given connections (for the highlight lens). */
export function roomsOf(connections: ConnDescriptor[]): string[] {
  const set = new Set<string>()
  for (const c of connections) for (const r of c.rooms) set.add(r)
  return [...set].sort()
}
