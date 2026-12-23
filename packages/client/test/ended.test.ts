import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract, SuperLineError } from '@super-line/core'
import { createSuperLineClient } from '@super-line/client'
import { createSuperLineServer } from '@super-line/server'
import { memoryCollections } from '@super-line/collections-memory'
import { crdtCollectionsClient, crdtMemoryCollections } from '@super-line/collections-crdt-memory'
import { createLoopbackTransport } from '@super-line/transport-loopback'

const contract = defineContract({
  collections: {
    notes: { schema: z.object({ id: z.string() }), key: 'id' },
    scenes: { schema: z.object({ title: z.string().optional() }), crdt: {} },
  },
  roles: {
    user: {
      env: z.object({ region: z.string() }),
      clientToServer: { ping: { input: z.object({}), output: z.object({}) } },
      serverToClient: { feed: { payload: z.object({ n: z.number() }), subscribe: true } },
    },
  },
})

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

// `authenticate` hangs until `answer` runs, so what is opened first is still waiting when the client ends
function boot(answer: () => void, opts: { reconnect?: boolean } = {}) {
  const loop = createLoopbackTransport()
  let finish = (): void => {}
  const srv = createSuperLineServer(contract, {
    transports: [loop.server],
    collections: memoryCollections(),
    crdtCollections: crdtMemoryCollections(),
    policies: { notes: { read: () => undefined }, scenes: { read: () => true } },
    authenticate: async () => {
      await new Promise<void>((resolve) => (finish = resolve))
      answer()
      return { role: 'user' as const, ctx: {} }
    },
  })
  srv.implement({ user: { ping: async () => ({}) } })
  const client = createSuperLineClient(contract, {
    transport: loop.client(),
    role: 'user',
    crdtCollections: crdtCollectionsClient(),
    ...opts,
  })
  cleanups.push(() => client.close(), () => srv.close())
  return { client, finish: () => finish() }
}

type Client = ReturnType<typeof boot>['client']

const open = (client: Client): Record<string, Promise<unknown>> => ({
  topic: client.subscribe('feed', () => {}).ready,
  collection: client.collection('notes').subscribe().ready,
  query: client.collection('notes').query(),
  doc: client.collection('scenes').open('s1').ready,
  env: client.env.ready,
})

async function outcomes(opened: Record<string, Promise<unknown>>): Promise<Record<string, unknown>> {
  const settled = Object.entries(opened).map(async ([name, promise]) => [
    name,
    await Promise.race([
      promise.then(() => 'resolved', (e: SuperLineError) => `${e.code}: ${e.message}`),
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 300)),
    ]),
  ])
  return Object.fromEntries(await Promise.all(settled))
}

const all = (outcome: string) => ({ topic: outcome, collection: outcome, query: outcome, doc: outcome, env: outcome })

describe('a client that will never connect again rejects everything waiting for the server', () => {
  it('after a refused credential, with the error authenticate threw', async () => {
    const { client, finish } = boot(() => {
      throw new SuperLineError('UNAUTHORIZED', 'token revoked')
    })
    const before = outcomes(open(client))
    finish()
    expect(await before).toEqual(all('UNAUTHORIZED: token revoked'))
    expect(await outcomes(open(client))).toEqual(all('UNAUTHORIZED: token revoked'))
    client.close()
    expect(await outcomes(open(client))).toEqual(all('UNAUTHORIZED: token revoked'))
  })

  it('after close()', async () => {
    const { client } = boot(() => {})
    const before = outcomes(open(client))
    client.close()
    expect(await before).toEqual(all('DISCONNECTED: Client closed'))
    expect(await outcomes(open(client))).toEqual(all('DISCONNECTED: Client closed'))
  })

  it('after a drop with reconnect: false, later requests included', async () => {
    const { client, finish } = boot(
      () => {
        throw new Error('auth store down')
      },
      { reconnect: false },
    )
    const before = outcomes(open(client))
    finish()
    const dropped = 'DISCONNECTED: Connection closed'
    expect(await before).toEqual(all(dropped))
    expect(await outcomes({ ...open(client), request: client.ping({}) })).toEqual({ ...all(dropped), request: dropped })
  })

  it('a topic that was live rejects a new subscriber instead of reporting it ready', async () => {
    const { client, finish } = boot(() => {})
    const live = client.subscribe('feed', () => {})
    finish()
    await live.ready
    client.close()
    await expect(client.subscribe('feed', () => {}).ready).rejects.toMatchObject({ code: 'DISCONNECTED' })
  })
})
