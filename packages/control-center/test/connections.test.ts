import { describe, expect, it } from 'vitest'
import type { ConnDescriptor, InspectorEnvelope } from '@super-line/core'
import {
  connectionFilterParams,
  formatConnectionSort,
  matchesConnection,
  nextConnectionSort,
  parseConnectionFilters,
  parseConnectionSort,
  sortConnections,
  trackConnection,
  type ConnectionFilters,
} from '../src/lib/connections.js'
import type { Directory } from '../src/lib/identity.js'
import { mergeParams } from '../src/lib/navigation.js'

const conn = (over: Partial<ConnDescriptor>): ConnDescriptor => ({
  id: 'c1',
  role: 'user',
  nodeId: 'n1',
  nodeName: 'node-1',
  connectedAt: 0,
  rooms: [],
  transport: 'websocket',
  ...over,
})

const directory: Directory = new Map([
  ['u1', { userId: 'u1', displayName: 'Mert Dogar' }],
  ['u2', { userId: 'u2', displayName: 'Ada' }],
])

const filters = (over: Partial<ConnectionFilters>): ConnectionFilters => ({ ...parseConnectionFilters({}), ...over })

describe('connection filters', () => {
  const connection = conn({ id: 'abc-1', userId: 'u1', rooms: ['lobby'], nodeName: 'edge-7', transport: 'sse' })

  it('finds the text in every column', () => {
    for (const text of ['mert', 'u1', 'ABC', 'lobby', 'edge-7', 'http', 'user'])
      expect(matchesConnection(connection, filters({ text }), directory), text).toBe(true)
    expect(matchesConnection(connection, filters({ text: 'ada' }), directory)).toBe(false)
  })

  it('needs every filter to match, and any value within one', () => {
    const roles = new Set(['user', 'guest'])
    expect(matchesConnection(connection, filters({ roles }), directory)).toBe(true)
    expect(matchesConnection(connection, filters({ roles, nodes: new Set(['n2']) }), directory)).toBe(false)
    expect(matchesConnection(connection, filters({ wires: new Set(['http']) }), directory)).toBe(true)
    expect(matchesConnection(connection, filters({ wires: new Set(['websocket']) }), directory)).toBe(false)
  })

  it('survives the trip through the URL', () => {
    const roles = new Set(['a,b', 'guest'])
    const params = mergeParams({}, connectionFilterParams({ roles, wires: new Set(['http']) }))
    const parsed = parseConnectionFilters(params)
    expect(parsed).toEqual(filters({ roles, wires: new Set(['http']) }))
    expect(parseConnectionFilters({ wires: 'http,smoke' }).wires).toEqual(new Set(['http']))
  })
})

describe('connection sorting', () => {
  const connections = [
    conn({ id: 'c1', userId: 'u1', connectedAt: 1, nodeName: 'node-10' }),
    conn({ id: 'c2', connectedAt: 3, nodeName: 'node-2' }),
    conn({ id: 'c3', userId: 'u2', connectedAt: 2, nodeName: 'node-1' }),
  ]
  const order = (sort: string): string =>
    sortConnections(connections, parseConnectionSort(sort), directory)
      .map(({ id }) => id)
      .join()

  it('sorts users by the name on screen, and keeps those without one last both ways', () => {
    expect(order('user')).toBe('c3,c1,c2')
    expect(order('-user')).toBe('c1,c3,c2')
  })

  it('sorts nodes in counting order and connections by time', () => {
    expect(order('node')).toBe('c3,c2,c1')
    expect(order('connected')).toBe('c1,c3,c2')
  })

  it('starts with the newest, also for a param it does not know', () => {
    expect(order('')).toBe('c2,c3,c1')
    expect(order('colour')).toBe('c2,c3,c1')
  })

  it('writes no param for the default order, and flips a column clicked twice', () => {
    const start = parseConnectionSort(undefined)
    expect(formatConnectionSort(start)).toBeUndefined()
    const byUser = nextConnectionSort(start, 'user')
    expect(formatConnectionSort(byUser)).toBe('user')
    expect(formatConnectionSort(nextConnectionSort(byUser, 'user'))).toBe('-user')
    expect(formatConnectionSort(nextConnectionSort(start, 'connected'))).toBe('connected')
    expect(formatConnectionSort(nextConnectionSort(byUser, 'connected'))).toBeUndefined()
  })
})

describe('trackConnection', () => {
  const closed: InspectorEnvelope = {
    event: { type: 'disconnect', connId: 'c1', nodeId: 'n1' },
    ts: 500,
    originNodeId: 'n1',
  }
  const open = trackConnection(null, 'c1', [conn({})], [], 100)

  it('follows the live descriptor', () => {
    const joined = conn({ rooms: ['lobby'] })
    expect(trackConnection(open, 'c1', [joined], [], 200)).toEqual({ id: 'c1', descriptor: joined })
  })

  it('returns the same object while nothing changes', () => {
    const connection = conn({})
    const tracked = trackConnection(null, 'c1', [connection], [], 100)
    expect(trackConnection(tracked, 'c1', [connection], [], 200)).toBe(tracked)
    const gone = trackConnection(tracked, 'c1', [], [], 300)
    expect(trackConnection(gone, 'c1', [], [], 400)).toBe(gone)
  })

  it('keeps the last descriptor of a dropped connection, with the time its node reported', () => {
    expect(trackConnection(open, 'c1', [], [closed], 900)).toEqual({
      id: 'c1',
      descriptor: conn({}),
      dropped: { at: 500, reported: true },
    })
  })

  it('says when it noticed a drop that no node reported, and corrects that when a report comes', () => {
    const gone = trackConnection(open, 'c1', [], [], 900)
    expect(gone.dropped).toEqual({ at: 900, reported: false })
    expect(trackConnection(gone, 'c1', [], [closed], 950).dropped).toEqual({ at: 500, reported: true })
  })

  it('does not call a connection dropped that it never saw, unless a node reported it', () => {
    expect(trackConnection(null, 'c1', [], [], 100)).toEqual({ id: 'c1' })
    expect(trackConnection(null, 'c1', [], [closed], 900).dropped).toEqual({ at: 500, reported: true })
  })

  it('starts over for another connection', () => {
    const other = conn({ id: 'c2' })
    expect(trackConnection(open, 'c2', [other], [], 200)).toEqual({ id: 'c2', descriptor: other })
  })
})
