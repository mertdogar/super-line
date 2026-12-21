import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnDescriptor, InspectorEvent } from '@super-line/core'
import { createRefreshScheduler, partsChangedBy, type ClusterPart } from '../src/lib/cluster-refresh.js'

const traffic: InspectorEvent[] = [
  { type: 'msg.request', connId: 'c', role: 'user', name: 'ping', input: null, reqId: 1 },
  { type: 'msg.response', connId: 'c', name: 'ping', ok: true, reqId: 1 },
  { type: 'msg.event', target: 'c', name: 'tick', data: null },
  { type: 'msg.broadcast', room: 'r', name: 'tick', data: null },
  { type: 'msg.publish', topic: 't', data: null },
  { type: 'msg.serverRequest', target: 'c', name: 'ask', input: null, reqId: 1 },
  { type: 'msg.serverReply', target: 'c', name: 'ask', ok: true, reqId: 1 },
  { type: 'collection.sub', connId: 'c', role: 'user', n: 'users', sid: 1, query: {}, ok: true },
  { type: 'collection.unsub', connId: 'c', n: 'users', sid: 1 },
  { type: 'collection.write', connId: 'c', role: 'user', ops: [], ok: true },
  { type: 'collection.change', n: 'users', op: 'insert', id: 'u' },
  { type: 'crdt.open', connId: 'c', n: 'docs', id: 'd', ok: true },
  { type: 'crdt.write', connId: 'c', n: 'docs', id: 'd', origin: 'c', deltaBytes: 1, ok: true },
  { type: 'crdt.close', connId: 'c', n: 'docs', id: 'd' },
  { type: 'crdt.change', n: 'docs', id: 'd', origin: 'c', deltaBytes: 1 },
  { type: 'crdt.delete', n: 'docs', id: 'd' },
  { type: 'env.set', connId: 'c', nodeId: 'n', env: null },
]

describe('partsChangedBy', () => {
  it.each(traffic.map((event) => [event.type, event] as const))('%s changes nothing', (_, event) => {
    expect(partsChangedBy(event)).toEqual([])
  })

  it('maps lifecycle events to the views they change', () => {
    expect(partsChangedBy({ type: 'connect', descriptor: {} as ConnDescriptor })).toEqual(['topology', 'connections'])
    expect(partsChangedBy({ type: 'disconnect', connId: 'c', nodeId: 'n' })).toEqual(['topology', 'connections'])
    expect(partsChangedBy({ type: 'room.add', connId: 'c', room: 'r' })).toEqual(['connections', 'node'])
    expect(partsChangedBy({ type: 'room.remove', connId: 'c', room: 'r' })).toEqual(['connections', 'node'])
    expect(partsChangedBy({ type: 'topic.sub', connId: 'c', topic: 't' })).toEqual(['node'])
    expect(partsChangedBy({ type: 'topic.unsub', connId: 'c', topic: 't' })).toEqual(['node'])
  })
})

describe('createRefreshScheduler', () => {
  const calls: ClusterPart[][] = []
  const start = () => createRefreshScheduler({ settleMs: 250, maxWaitMs: 1000, refresh: (parts) => calls.push(parts) })

  beforeEach(() => {
    calls.length = 0
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('merges a burst into one refresh after it settles', () => {
    const scheduler = start()
    scheduler.request(['topology', 'connections'])
    vi.advanceTimersByTime(100)
    scheduler.request(['connections', 'node'])
    vi.advanceTimersByTime(249)
    expect(calls).toEqual([])
    vi.advanceTimersByTime(1)
    expect(calls).toEqual([['topology', 'connections', 'node']])
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(1)
  })

  it('never waits past the maximum, and still refreshes once after the last event', () => {
    const scheduler = start()
    for (let elapsed = 0; elapsed < 1100; elapsed += 100) {
      scheduler.request(['connections'])
      vi.advanceTimersByTime(100)
    }
    expect(calls).toHaveLength(1)
    vi.advanceTimersByTime(250)
    expect(calls).toHaveLength(2)
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(2)
  })

  it('ignores an empty request and stops on dispose', () => {
    const scheduler = start()
    scheduler.request([])
    vi.advanceTimersByTime(2000)
    expect(calls).toEqual([])
    scheduler.request(['node'])
    scheduler.dispose()
    vi.advanceTimersByTime(2000)
    expect(calls).toEqual([])
  })
})
