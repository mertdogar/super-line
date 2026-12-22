import { describe, expect, it } from 'vitest'
import type { ConnDescriptor, InspectorEvent } from '@super-line/core'
import { appendToFeed, emptyFeed, type Arrival } from '../src/lib/feed-buffer.js'
import { formatRate, sameTraffic, trafficOf as trafficOfFeed, type Traffic } from '../src/lib/traffic.js'

const NOW = 1_000_000

/** Every node's clock is an hour behind: only the time of arrival may count. */
const at = (secondsAgo: number, event: InspectorEvent, originNodeId = 'n1'): Arrival => ({
  envelope: { event, ts: NOW - secondsAgo * 1000 - 3_600_000, originNodeId },
  receivedAt: NOW - secondsAgo * 1000,
})
const trafficOf = (newestFirst: readonly Arrival[], held: readonly ConnDescriptor[], now: number): Traffic =>
  trafficOfFeed(appendToFeed(emptyFeed(0), [...newestFirst].reverse()), held, now)
const request = (connId: string): InspectorEvent => ({
  type: 'msg.request',
  connId,
  role: 'user',
  name: 'send',
  input: null,
  reqId: 1,
})
const failure = (connId: string): InspectorEvent => ({
  type: 'msg.response',
  connId,
  name: 'send',
  ok: false,
  error: { code: 'VALIDATION', message: 'bad' },
  reqId: 1,
})
const conn = (id: string, nodeId: string, rooms: string[] = []): ConnDescriptor => ({
  id,
  role: 'user',
  nodeId,
  nodeName: nodeId,
  connectedAt: 0,
  rooms,
})
const connections = [conn('c1', 'n1', ['lobby']), conn('c2', 'n2', ['lobby']), conn('c3', 'n3')]

describe('trafficOf', () => {
  it('counts events per second over the last 10 s, whatever else the buffer holds', () => {
    const recent = Array.from({ length: 25 }, () => at(4, request('c1')))
    const old = Array.from({ length: 3000 }, () => at(11, request('c1')))
    expect(trafficOf([...recent, ...old], connections, NOW).servers.get('n1')?.eventsPerSecond).toBe(2.5)
  })

  it('counts the errors of the last minute and forgets older ones', () => {
    const feed = [at(5, failure('c1')), at(5, failure('c2'), 'n2'), at(59, failure('c1')), at(61, failure('c1'))]
    const { servers } = trafficOf(feed, connections, NOW)
    expect(servers.get('n1')?.errors).toBe(2)
    expect(servers.get('n2')?.errors).toBe(1)
    expect(servers.has('n3')).toBe(false)
  })

  it('counts events and errors that the buffer has already dropped', () => {
    const busy = Array.from({ length: 12_000 }, (_, i) => at(6 - i / 2000, i % 100 === 0 ? failure('c1') : request('c1')))
    let feed = emptyFeed(0)
    for (let start = 0; start < busy.length; start += 200) feed = appendToFeed(feed, busy.slice(start, start + 200))
    expect(feed.entries.length).toBeLessThan(6001)
    expect(trafficOfFeed(feed, connections, NOW).servers.get('n1')).toEqual({ eventsPerSecond: 1200, errors: 120 })
  })

  it('moves the line of a connection for 3 s after its last event', () => {
    const { activeConnections } = trafficOf([at(2, request('c1')), at(4, request('c2'), 'n2')], connections, NOW)
    expect([...activeConnections]).toEqual(['c1'])
  })

  it('moves the lines a broadcast travels: to the bus, to the nodes with members, to the members', () => {
    const broadcast: InspectorEvent = { type: 'msg.broadcast', room: 'lobby', name: 'hi', data: null }
    const traffic = trafficOf([at(1, broadcast, 'n3')], connections, NOW)
    expect([...traffic.activeServers].sort()).toEqual(['n1', 'n2', 'n3'])
    expect([...traffic.activeConnections].sort()).toEqual(['c1', 'c2'])
  })

  it('moves the bus lines for an event only when its target is on another node', () => {
    const push = (target: string): InspectorEvent => ({ type: 'msg.event', target, name: 'hi', data: null })
    expect([...trafficOf([at(1, push('c1'), 'n1')], connections, NOW).activeServers]).toEqual([])
    const remote = trafficOf([at(1, push('c2'), 'n1')], connections, NOW)
    expect([...remote.activeServers].sort()).toEqual(['n1', 'n2'])
    expect([...remote.activeConnections]).toEqual(['c2'])
  })

  it('moves every connection of the user an event is addressed to', () => {
    const push: InspectorEvent = { type: 'msg.event', target: 'ada', name: 'hi', data: null }
    const ofAda = [{ ...conn('c1', 'n1'), userId: 'ada' }, { ...conn('c2', 'n2'), userId: 'ada' }, conn('c3', 'n3')]
    const traffic = trafficOf([at(1, push, 'n1')], ofAda, NOW)
    expect([...traffic.activeConnections]).toEqual(['c1', 'c2'])
    expect([...traffic.activeServers].sort()).toEqual(['n1', 'n2'])
  })

  it('moves no connection for a publish or a row change, whose receivers are not reported', () => {
    const feed = [
      at(1, { type: 'msg.publish', topic: 'news', data: null }),
      at(1, { type: 'collection.change', n: 'users', op: 'update', id: 'u1' }, 'n2'),
    ]
    const traffic = trafficOf(feed, connections, NOW)
    expect([...traffic.activeConnections]).toEqual([])
    expect([...traffic.activeServers]).toEqual(['n1'])
  })
})

describe('sameTraffic', () => {
  it('is false only when something on screen would change', () => {
    const quiet = trafficOf([], connections, NOW)
    expect(sameTraffic(quiet, trafficOf([at(99, request('c1'))], connections, NOW))).toBe(true)
    expect(sameTraffic(quiet, trafficOf([at(1, request('c1'))], connections, NOW))).toBe(false)
  })
})

describe('formatRate', () => {
  it('keeps one decimal below 10 and stays short above', () => {
    expect([0, 0.1, 2.5, 7, 12.4, 999.7, 1240].map(formatRate)).toEqual(['0', '0.1', '2.5', '7', '12', '1k', '1.2k'])
  })
})
