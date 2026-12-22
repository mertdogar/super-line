import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectionQuery, InspectorEnvelope, InspectorEvent } from '@super-line/core'
import type { InspectorClient } from '../src/lib/inspector-client.js'
import { openSnapshot, PAGE_SIZE, watchRow, type CollectionSnapshot, type RowState } from '../src/lib/collection-snapshot.js'

const info = { name: 'tasks', key: 'id', crdt: false }
const flush = () => vi.advanceTimersByTimeAsync(300)
const rowsFrom = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({ id: `t${start + index}` }))

function fakeClient() {
  const requests: Array<{ collection: string; query: CollectionQuery; resolve: (rows: unknown[]) => void; reject: (error: Error) => void }> = []
  const listeners = new Set<(envelope: InspectorEnvelope) => void>()
  const client = {
    queryCollection: (collection: string, query: CollectionQuery) =>
      new Promise((resolve, reject) => requests.push({ collection, query, resolve, reject })),
    onEvent: (listener: (envelope: InspectorEnvelope) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as InspectorClient
  const emit = (event: InspectorEvent) => {
    for (const listener of listeners) listener({ event, ts: 0, originNodeId: 'n1' })
  }
  const change = (id: string, collection = 'tasks') => emit({ type: 'collection.change', n: collection, op: 'update', id })
  return { client, requests, emit, change, listeners }
}

function open(client: InspectorClient, collection = info, query: CollectionQuery = {}) {
  let latest: CollectionSnapshot | undefined
  const handle = openSnapshot(client, collection, () => query, (snapshot) => (latest = snapshot))
  return { handle, latest: () => latest! }
}

beforeEach(() => void vi.useFakeTimers({ now: 1_000 }))
afterEach(() => void vi.useRealTimers())

describe('openSnapshot', () => {
  it('ignores an answer for a table that was closed, however late it lands', async () => {
    const { client, requests, listeners } = fakeClient()
    const first = open(client)
    first.handle.close()
    const second = open(client, { ...info, name: 'users' })
    requests[1]!.resolve([{ id: 'u1' }])
    await flush()
    requests[0]!.resolve([{ id: 't1' }])
    await flush()
    expect(first.latest().rows).toEqual([])
    expect(second.latest().rows).toEqual([{ id: 'u1' }])
    expect(listeners.size).toBe(1)
  })

  it('uses only the latest of two overlapping reads', async () => {
    const { client, requests } = fakeClient()
    const { handle, latest } = open(client)
    handle.reload()
    requests[1]!.resolve([{ id: 'new' }])
    await flush()
    requests[0]!.resolve([{ id: 'old' }])
    await flush()
    expect(latest().rows).toEqual([{ id: 'new' }])
  })

  it('says whether there are more rows without guessing from a full page', async () => {
    const { client, requests } = fakeClient()
    const { latest, handle } = open(client)
    expect(requests[0]!.query).toMatchObject({ offset: 0, limit: PAGE_SIZE + 1 })
    requests[0]!.resolve(rowsFrom(0, PAGE_SIZE + 1))
    await flush()
    expect(latest()).toMatchObject({ more: true, loading: false, asOf: 1_000 })
    expect(latest().rows).toHaveLength(PAGE_SIZE)
    handle.loadMore()
    expect(requests[1]!.query).toMatchObject({ offset: PAGE_SIZE, limit: PAGE_SIZE + 1 })
    requests[1]!.resolve(rowsFrom(PAGE_SIZE, PAGE_SIZE))
    await flush()
    expect(latest().rows).toHaveLength(2 * PAGE_SIZE)
    expect(latest().more).toBe(false)
  })

  it('leaves the rows still and counts each changed row of this collection once', async () => {
    const { client, requests, change } = fakeClient()
    const { latest } = open(client)
    requests[0]!.resolve([{ id: 't1' }])
    await flush()
    change('t1')
    change('t1')
    change('t9')
    change('u1', 'users')
    await flush()
    expect(latest().rows).toEqual([{ id: 't1' }])
    expect([...latest().changed]).toEqual(['t1', 't9'])
  })

  it('keeps a change that lands during a reload, and forgets the ones before it', async () => {
    const { client, requests, change } = fakeClient()
    const { handle, latest } = open(client)
    requests[0]!.resolve([])
    await flush()
    change('before')
    await flush()
    handle.reload()
    change('during')
    requests[1]!.resolve([])
    await flush()
    expect([...latest().changed]).toEqual(['during'])
  })

  it('reads everything again to load more of a collection that changed', async () => {
    const { client, requests, change } = fakeClient()
    const { handle } = open(client)
    requests[0]!.resolve(rowsFrom(0, PAGE_SIZE + 1))
    await flush()
    change('t5')
    handle.loadMore()
    expect(requests[1]!.query).toMatchObject({ offset: 0, limit: 2 * PAGE_SIZE + 1 })
  })

  it('keeps the rows when a reload fails, and reports the failure', async () => {
    const { client, requests } = fakeClient()
    const { handle, latest } = open(client)
    requests[0]!.resolve([{ id: 't1' }])
    await flush()
    handle.reload()
    requests[1]!.reject(new Error('Inspector disconnected'))
    await flush()
    expect(latest()).toMatchObject({ rows: [{ id: 't1' }], asOf: 1_000, error: 'Inspector disconnected', loading: false })
  })

  it('starts from the rows of before a reconnect, and keeps them when the first read fails', async () => {
    const before: CollectionSnapshot = {
      rows: rowsFrom(0, 250),
      more: true,
      asOf: 500,
      changed: new Set(['t5']),
      loading: false,
      error: null,
    }
    const { client, requests } = fakeClient()
    let latest: CollectionSnapshot | undefined
    const handle = openSnapshot(client, info, () => ({}), (snapshot) => (latest = snapshot), before)
    expect(requests[0]!.query).toMatchObject({ offset: 0, limit: 251 })
    expect(latest).toEqual({ ...before, loading: true })
    requests[0]!.reject(new Error('timeout'))
    await flush()
    expect(latest).toEqual({ ...before, error: 'timeout' })

    // changes during the drop were not seen, so the next page alone could not be trusted
    handle.loadMore()
    expect(requests[1]!.query).toMatchObject({ offset: 0, limit: 351 })
    requests[1]!.resolve(rowsFrom(0, 3))
    await flush()
    expect(latest).toMatchObject({ asOf: 1_300, error: null, changed: new Set() })
    expect(latest!.rows).toHaveLength(3)
  })

  it('does not merge rows whose key the server redacts', async () => {
    const { client, requests } = fakeClient()
    const { handle, latest } = open(client)
    requests[0]!.resolve(Array.from({ length: PAGE_SIZE + 1 }, () => ({ id: '[Redacted]' })))
    await flush()
    handle.loadMore()
    requests[1]!.resolve([{ id: '[Redacted]' }])
    await flush()
    expect(latest().rows).toHaveLength(PAGE_SIZE + 1)
  })

  it('counts changed and deleted documents', async () => {
    const { client, requests, emit } = fakeClient()
    const { latest } = open(client, { ...info, name: 'scenes', crdt: true })
    requests[0]!.resolve([])
    await flush()
    emit({ type: 'crdt.change', n: 'scenes', id: 's1', origin: 'o', deltaBytes: 1 })
    emit({ type: 'crdt.delete', n: 'scenes', id: 's2' })
    await flush()
    expect([...latest().changed]).toEqual(['s1', 's2'])
  })
})

describe('watchRow', () => {
  function watch(client: InspectorClient, id: string, crdt = false) {
    let latest: RowState | undefined
    const stop = watchRow(client, { ...info, crdt }, id, (state) => (latest = state))
    return { stop, latest: () => latest! }
  }

  it('tells loading, a missing row and a failure apart', async () => {
    const { client, requests } = fakeClient()
    const { latest } = watch(client, 't1')
    expect(latest()).toEqual({ row: null, loading: true, error: null })
    requests[0]!.resolve([])
    await flush()
    expect(latest()).toEqual({ row: null, loading: false, error: null })
    const failing = watch(client, 't2')
    requests[1]!.reject(new Error('INTERNAL'))
    await flush()
    expect(failing.latest()).toEqual({ row: null, loading: false, error: 'INTERNAL' })
  })

  it('reads the row again when it changes, once for a burst', async () => {
    const { client, requests, change } = fakeClient()
    const { latest, stop } = watch(client, 't1')
    requests[0]!.resolve([{ id: 't1', status: 'todo' }])
    await flush()
    change('t2')
    change('t1')
    change('t1')
    await flush()
    expect(requests).toHaveLength(2)
    requests[1]!.resolve([{ id: 't1', status: 'done' }])
    await flush()
    expect(latest().row).toEqual({ id: 't1', status: 'done' })
    change('t1')
    stop()
    await flush()
    expect(requests).toHaveLength(2)
  })

  it('does not take a document whose id only contains the wanted one', async () => {
    const { client, requests } = fakeClient()
    const { latest } = watch(client, 'a', true)
    requests[0]!.resolve([{ id: 'ba' }, { id: 'a' }])
    await flush()
    expect(latest().row).toEqual({ id: 'a' })
    const crowded = watch(client, 'a', true)
    requests[1]!.resolve(Array.from({ length: 100 }, (_, index) => ({ id: `a${index}` })))
    await flush()
    expect(crowded.latest().error).toBe('more than 100 document ids contain a')
  })
})
