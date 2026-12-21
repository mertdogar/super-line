import { describe, expect, it } from 'vitest'
import type { InspectorClient, InspectorStatus } from '../src/lib/inspector-client.js'
import { watchCollection, type CollectionState } from '../src/hooks/use-inspector-collection.js'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function fakeClient(initial: InspectorStatus = 'open') {
  const rowSets: Array<{
    resolve: (rows: unknown[]) => void
    reject: (error: Error) => void
    change: (rows: unknown[]) => void
    closed: boolean
  }> = []
  let notifyStatus: ((status: InspectorStatus) => void) | undefined
  const client = {
    onStatus(callback: (status: InspectorStatus) => void) {
      notifyStatus = callback
      callback(initial)
      return () => {
        notifyStatus = undefined
      }
    },
    subscribeCollection() {
      let rows: unknown[] = []
      let listener: (() => void) | undefined
      let resolveReady!: () => void
      let rejectReady!: (error: Error) => void
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve
        rejectReady = reject
      })
      const control = {
        resolve: (next: unknown[]) => {
          rows = next
          resolveReady()
        },
        reject: rejectReady,
        change: (next: unknown[]) => {
          rows = next
          listener?.()
        },
        closed: false,
      }
      rowSets.push(control)
      return {
        rows: () => rows,
        ready,
        subscribe: (callback: () => void) => {
          listener = callback
          return () => {}
        },
        close: () => {
          control.closed = true
          listener = undefined
        },
      }
    },
  } as unknown as InspectorClient
  return { client, rowSets, setStatus: (status: InspectorStatus) => notifyStatus?.(status) }
}

function watch(client: InspectorClient) {
  const states: CollectionState<unknown>[] = []
  const stop = watchCollection(client, 'jobs', {}, (state) => states.push(state))
  return { latest: () => states.at(-1), stop }
}

describe('watchCollection', () => {
  it('tells loading apart from an empty collection, then follows changes', async () => {
    const { client, rowSets } = fakeClient()
    const { latest } = watch(client)
    expect(latest()).toEqual({ rows: [], loading: true, error: null })
    rowSets[0]!.resolve([])
    await flush()
    expect(latest()).toEqual({ rows: [], loading: false, error: null })
    rowSets[0]!.change([{ id: 'a' }])
    expect(latest()).toEqual({ rows: [{ id: 'a' }], loading: false, error: null })
  })

  it('reports a failed query and releases the subscription', async () => {
    const { client, rowSets } = fakeClient()
    const { latest } = watch(client)
    rowSets[0]!.reject(new Error('NOT_FOUND'))
    await flush()
    expect(latest()).toEqual({ rows: [], loading: false, error: 'NOT_FOUND' })
    expect(rowSets[0]!.closed).toBe(true)
  })

  it('drops the rows on a disconnect, resubscribes on reopen, and shows no stale rows when that fails', async () => {
    const { client, rowSets, setStatus } = fakeClient()
    const { latest } = watch(client)
    rowSets[0]!.resolve([{ id: 'a' }])
    await flush()
    setStatus('closed')
    expect(latest()).toEqual({ rows: [], loading: true, error: null })
    expect(rowSets[0]!.closed).toBe(true)
    setStatus('open')
    rowSets[1]!.reject(new Error('INTERNAL'))
    await flush()
    expect(latest()).toEqual({ rows: [], loading: false, error: 'INTERNAL' })
  })

  it('ignores the rejection a dropped connection causes in the query it interrupted', async () => {
    const { client, rowSets, setStatus } = fakeClient()
    const { latest } = watch(client)
    rowSets[0]!.reject(new Error('Inspector disconnected'))
    setStatus('closed')
    await flush()
    expect(latest()).toEqual({ rows: [], loading: true, error: null })
  })

  it('waits for the connection before querying, and stays silent after stop', async () => {
    const { client, rowSets, setStatus } = fakeClient('connecting')
    const { latest, stop } = watch(client)
    expect(rowSets).toHaveLength(0)
    setStatus('open')
    expect(rowSets).toHaveLength(1)
    stop()
    rowSets[0]!.resolve([{ id: 'a' }])
    await flush()
    expect(latest()).toEqual({ rows: [], loading: true, error: null })
    expect(rowSets[0]!.closed).toBe(true)
  })
})
