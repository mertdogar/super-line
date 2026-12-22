import { describe, expect, it } from 'vitest'
import type { ConnDescriptor, NodeStat, NodeView } from '@super-line/core'
import {
  BUS_ID,
  buildGraph,
  graphBounds,
  matchesHighlight,
  rolesOf,
  roomsOf,
  type Graph,
  type GraphNode,
  viewportShowing,
} from '../src/lib/topology.js'

const conn = (
  id: string,
  nodeId: string,
  role: string,
  rooms: string[] = [],
  transport?: string,
): ConnDescriptor => ({
  id,
  role,
  nodeId,
  nodeName: nodeId,
  connectedAt: 0,
  rooms,
  ...(transport !== undefined ? { transport } : {}),
})

describe('buildGraph', () => {
  it('single node: no bus, conns hang off the node, labelled by nodeName', () => {
    const topo: NodeStat[] = [{ nodeId: 'nodeA', nodeName: 'node-1', connections: 2, rooms: 1, alive: true }]
    const conns = [conn('c1', 'nodeA', 'user', ['lobby']), conn('c2', 'nodeA', 'agent')]
    const g = buildGraph(topo, conns, null)

    expect(g.nodes.find((n) => n.kind === 'bus')).toBeUndefined()
    expect(g.nodes.filter((n) => n.kind === 'server')).toHaveLength(1)
    expect(g.nodes.find((n) => n.kind === 'server')?.label).toBe('node-1') // friendly name, not the id
    expect(g.nodes.filter((n) => n.kind === 'conn')).toHaveLength(2)
    // every conn has an edge to its node; no bus edges
    expect(g.edges.filter((e) => e.kind === 'conn')).toHaveLength(2)
    expect(g.edges.filter((e) => e.kind === 'bus')).toHaveLength(0)
  })

  it('multi node: bus hub with node→bus edges', () => {
    const topo: NodeStat[] = [
      { nodeId: 'nodeA', nodeName: 'nodeA', connections: 1, rooms: 0, alive: true },
      { nodeId: 'nodeB', nodeName: 'nodeB', connections: 1, rooms: 0, alive: true },
    ]
    const conns = [conn('c1', 'nodeA', 'user'), conn('c2', 'nodeB', 'user')]
    const g = buildGraph(topo, conns, null)

    expect(g.nodes.find((n) => n.id === BUS_ID)?.kind).toBe('bus')
    expect(g.nodes.filter((n) => n.kind === 'server')).toHaveLength(2)
    expect(g.edges.filter((e) => e.kind === 'bus')).toHaveLength(2) // each node → bus
    expect(g.edges.filter((e) => e.target === BUS_ID)).toHaveLength(2)
  })

  it('includes the connected node even when it has no connections', () => {
    const node: NodeView = { nodeId: 'idle', nodeName: 'idle', rooms: [], topics: [] }
    const g = buildGraph([], [], node)
    expect(g.nodes.filter((n) => n.kind === 'server').map((n) => n.id)).toEqual(['idle'])
  })

  it('caps connections and reports the overflow', () => {
    const conns = Array.from({ length: 510 }, (_, i) => conn(`c${i}`, 'nodeA', 'user'))
    const g = buildGraph([{ nodeId: 'nodeA', nodeName: 'nodeA', connections: 510, rooms: 0, alive: true }], conns, null)
    expect(g.nodes.filter((n) => n.kind === 'conn')).toHaveLength(500)
    expect(g.truncated).toBe(10)
  })

  it('carries the wire on conn nodes and a per-node breakdown on server nodes', () => {
    const topo: NodeStat[] = [{ nodeId: 'nodeA', nodeName: 'node-1', connections: 3, rooms: 0, alive: true }]
    const conns = [
      conn('c1', 'nodeA', 'user', [], 'websocket'),
      conn('c2', 'nodeA', 'user', [], 'sse'),
      conn('c3', 'nodeA', 'user', [], 'longpoll'),
    ]
    const g = buildGraph(topo, conns, null)

    const connNodes = g.nodes.filter((n) => n.kind === 'conn')
    expect(connNodes.map((n) => n.connection?.transport).sort()).toEqual(['longpoll', 'sse', 'websocket'])
    // sse + longpoll collapse to the http family → "1 ws / 2 http"
    expect(g.nodes.find((n) => n.kind === 'server')?.breakdown).toBe('2 http / 1 ws')
  })

  it('counts the connections of each role, by name', () => {
    expect(rolesOf([conn('c1', 'n', 'user'), conn('c2', 'n', 'guest'), conn('c3', 'n', 'user')])).toEqual([
      { role: 'guest', count: 1 },
      { role: 'user', count: 2 },
    ])
  })

  it('roomsOf collects distinct rooms', () => {
    expect(roomsOf([conn('c1', 'n', 'user', ['a', 'b']), conn('c2', 'n', 'user', ['b', 'c'])])).toEqual([
      'a',
      'b',
      'c',
    ])
  })
})

interface Point {
  x: number
  y: number
}

const overlaps = (first: GraphNode, second: GraphNode): boolean =>
  first.x < second.x + second.width &&
  second.x < first.x + first.width &&
  first.y < second.y + second.height &&
  second.y < first.y + first.height

const endOf = (graph: Graph, id: string, side: 'left' | 'right'): Point => {
  const node = graph.nodes.find((candidate) => candidate.id === id)!
  return { x: side === 'left' ? node.x : node.x + node.width, y: node.y + node.height / 2 }
}

/** Whether the straight line between two points passes through the inside of a node. */
function crosses(from: Point, to: Point, node: GraphNode): boolean {
  let [enter, leave] = [0, 1]
  for (const [start, delta, low, high] of [
    [from.x, to.x - from.x, node.x, node.x + node.width],
    [from.y, to.y - from.y, node.y, node.y + node.height],
  ] as const) {
    if (delta === 0) {
      if (start <= low || start >= high) return false
      continue
    }
    const [first, second] = [(low - start) / delta, (high - start) / delta].sort((a, b) => a - b) as [number, number]
    enter = Math.max(enter, first)
    leave = Math.min(leave, second)
  }
  return leave - enter > 1e-9
}

/** A graph with one server per entry, holding that many connections. */
const graphOf = (...connectionCounts: number[]): Graph =>
  buildGraph(
    connectionCounts.map((connections, i) => ({
      nodeId: `id-${i}`,
      nodeName: `node-${i + 1}`,
      connections,
      rooms: 0,
      alive: true,
    })),
    connectionCounts.flatMap((count, i) =>
      Array.from({ length: count }, (_, j) => conn(`${i}-${j}`, `id-${i}`, 'user')),
    ),
    null,
  )

describe('graph layout', () => {
  it.each([[[1]], [[9]], [[5, 3]], [[0, 12]], [[4, 4, 4]], [[12, 1, 0, 7, 3, 9, 2]]])(
    'draws every line clear of every other node: %j',
    (connectionCounts) => {
      const graph = graphOf(...connectionCounts)
      for (const [i, node] of graph.nodes.entries())
        for (const other of graph.nodes.slice(i + 1)) expect(overlaps(node, other)).toBe(false)
      const crossed = graph.edges.flatMap((edge) => {
        const from = endOf(graph, edge.source, edge.sourceSide)
        const to = endOf(graph, edge.target, edge.targetSide)
        return graph.nodes.filter((node) => crosses(from, to, node)).map((node) => `${edge.id} x ${node.id}`)
      })
      expect(crossed).toEqual([])
    },
  )

  it('keeps the lines of a crowded node inside its own cluster', () => {
    const graph = graphOf(120, 120, 120, 120)
    const clusterOf = (id: string): string => (id.startsWith('id-') ? id.slice(3) : id.split('-')[0]!)
    for (const [i, node] of graph.nodes.entries())
      for (const other of graph.nodes.slice(i + 1)) expect(overlaps(node, other)).toBe(false)
    for (const edge of graph.edges) {
      const from = endOf(graph, edge.source, edge.sourceSide)
      const to = endOf(graph, edge.target, edge.targetSide)
      const foreign = graph.nodes.filter(
        (node) => (edge.kind === 'bus' || clusterOf(node.id) !== clusterOf(edge.source)) && crosses(from, to, node),
      )
      expect(foreign).toEqual([])
    }
  })

  it('spreads two nodes to the left and right of the bus', () => {
    const graph = graphOf(4, 4)
    const { width, height } = graphBounds(graph.nodes)
    expect(width).toBeGreaterThan(height)
    const xOf = (id: string): number => graph.nodes.find((node) => node.id === id)!.x
    expect(xOf('id-0')).toBeLessThan(xOf(BUS_ID))
    expect(xOf(BUS_ID)).toBeLessThan(xOf('id-1'))
  })

  it('fits two nodes beside the rail and an open panel in a 1495px window, with 12px labels', () => {
    const [rail, panel, padding, zoom] = [224, 416, 2 * 8, 12 / 13]
    expect(rail + graphBounds(graphOf(4, 4).nodes).width * zoom + padding + panel).toBeLessThanOrEqual(1495)
  })

  it('does not move when the server lists the same cluster in another order', () => {
    const topology: NodeStat[] = ['node-10', 'node-2'].map((name) => ({
      nodeId: name,
      nodeName: name,
      connections: 1,
      rooms: 0,
      alive: true,
    }))
    const connections = [conn('b', 'node-2', 'user'), conn('a', 'node-2', 'user'), conn('c', 'node-10', 'user')]
    const positions = (graph: Graph): string[] => graph.nodes.map(({ id, x, y }) => `${id} ${x} ${y}`).sort()
    expect(positions(buildGraph(topology, connections, null))).toEqual(
      positions(buildGraph([...topology].reverse(), [...connections].reverse(), null)),
    )
  })

  it('marks the inspected node', () => {
    const graph = buildGraph([], [], { nodeId: 'n1', nodeName: 'node-1', rooms: [], topics: [] })
    expect(graph.nodes.find((node) => node.id === 'n1')?.inspected).toBe(true)
    expect(graphOf(1).nodes.some((node) => node.inspected)).toBe(false)
  })
})

describe('viewportShowing', () => {
  const size = { width: 800, height: 600 }
  const rect = { x: 100, y: 100, width: 100, height: 50 }

  it('leaves the viewport alone while the node is on screen', () => {
    const viewport = { x: 0, y: 0, zoom: 1 }
    expect(viewportShowing(rect, viewport, size)).toBe(viewport)
  })

  it('moves only as far, and only on the axis, that brings the node back', () => {
    expect(viewportShowing(rect, { x: -150, y: 0, zoom: 1 }, size)).toEqual({ x: -84, y: 0, zoom: 1 })
    expect(viewportShowing(rect, { x: 650, y: 0, zoom: 1 }, size)).toEqual({ x: 584, y: 0, zoom: 1 })
    expect(viewportShowing(rect, { x: 0, y: 400, zoom: 2 }, size)).toEqual({ x: 0, y: 284, zoom: 2 })
  })
})

describe('matchesHighlight', () => {
  const connection = { ...conn('c1', 'n', 'guest', ['lobby'], 'sse'), userId: 'u1' }

  it('matches on role, room, user and wire family', () => {
    expect(matchesHighlight(connection, { kind: 'role', value: 'guest' })).toBe(true)
    expect(matchesHighlight(connection, { kind: 'role', value: 'user' })).toBe(false)
    expect(matchesHighlight(connection, { kind: 'room', value: 'lobby' })).toBe(true)
    expect(matchesHighlight(connection, { kind: 'user', value: 'u1' })).toBe(true)
    expect(matchesHighlight(connection, { kind: 'transport', value: 'http' })).toBe(true)
    expect(matchesHighlight(connection, { kind: 'transport', value: 'websocket' })).toBe(false)
  })
})
