import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { EventSource } from 'eventsource'
import * as z from 'zod'
import { defineContract, SuperLineError, type Handshake } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient, type SuperLineClient } from '@super-line/client'
import { httpServerTransport, httpClientTransport } from '@super-line/transport-http'
import { tick, waitForWith } from '../../core/test/wait.js'

const waitFor = waitForWith(4000)

// Proves the CORE works over the HTTP transport (SSE + long-poll) — the interface proof for Step 2.
const contract = defineContract({
  roles: {
    user: {
      clientToServer: {
        echo: { input: z.object({ text: z.string() }), output: z.object({ text: z.string() }) },
      },
      serverToClient: {
        tick: { payload: z.object({ n: z.number() }) },
        feed: { payload: z.object({ v: z.number() }), subscribe: true },
      },
    },
  },
})

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})


async function boot(
  mode: 'sse' | 'longpoll',
  serverOpts: {
    heartbeat?: { interval?: number; maxMissed?: number } | false
    authenticate?: (handshake: Handshake) => { role: 'user'; ctx: { name: string } }
  } = {},
) {
  const httpServer = http.createServer()
  const srv = createSuperLineServer(contract, {
    transports: [httpServerTransport({ server: httpServer })],
    authenticate: (h: Handshake) => ({ role: 'user' as const, ctx: { name: h.query.name ?? 'anon' } }),
    ...serverOpts,
  })
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r))
  const { port } = httpServer.address() as AddressInfo
  const disconnects: Array<[number, string]> = []
  const client = createSuperLineClient(contract, {
    transport: httpClientTransport({ url: `http://127.0.0.1:${port}`, mode, EventSource }),
    role: 'user',
    params: { name: 'alice' },
    reconnectBaseMs: 10,
    onDisconnect: (code, reason) => disconnects.push([code, reason]),
  })
  cleanups.unshift(() => client.close())
  cleanups.push(() => srv.close())
  return { srv, client, disconnects }
}

for (const mode of ['sse', 'longpoll'] as const) {
  describe(`super-line over the HTTP transport (${mode})`, () => {
    it('round-trips a typed request', async () => {
      const { srv, client } = await boot(mode)
      srv.implement({ user: { echo: async ({ text }) => ({ text: text.toUpperCase() }) } })
      const out = await client.echo({ text: 'hi' })
      expect(out).toEqual({ text: 'HI' })
    })

    it('passes handshake params through authenticate', async () => {
      const { srv, client } = await boot(mode)
      let seenName: string | undefined
      srv.implement({
        user: {
          echo: async ({ text }, ctx) => {
            seenName = (ctx as { name: string }).name
            return { text }
          },
        },
      })
      await client.echo({ text: 'x' })
      expect(seenName).toBe('alice')
    })

    it('pushes a server event to the connection', async () => {
      const { srv, client } = await boot(mode)
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      const got: number[] = []
      client.on('tick', (d) => got.push(d.n))
      await client.echo({ text: 'connect' })
      srv.local.connections[0]!.emit('tick', { n: 7 })
      await waitFor(() => got.length === 1)
      expect(got).toEqual([7])
    })

    it('subscribes to a topic and receives a publish', async () => {
      const { srv, client } = await boot(mode)
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      const got: number[] = []
      const sub = client.subscribe('feed', (d) => got.push(d.v))
      await sub.ready
      srv.forRole('user').publish('feed', { v: 42 })
      await waitFor(() => got.length === 1)
      expect(got).toEqual([42])
    })

    it('answers heartbeat pings so the server records liveness', async () => {
      const { srv, client } = await boot(mode, { heartbeat: { interval: 20 } })
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      await client.echo({ text: 'connect' })
      const conn = srv.local.connections[0]!
      await waitFor(() => conn.lastPongAt !== undefined)
      expect(conn.lastPongAt).toBeGreaterThanOrEqual(conn.connectedAt)
    })

    it('reports connected and disconnects cleanly', async () => {
      const { srv, client } = await boot(mode)
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      await client.echo({ text: 'x' })
      expect(client.connected).toBe(true)
      await waitFor(() => srv.local.connections.length === 1)
      client.close()
      await waitFor(() => srv.local.connections.length === 0)
    })

    it('a refused credential stops the client with the error authenticate threw', async () => {
      let attempts = 0
      const { client, disconnects } = await boot(mode, {
        authenticate: () => {
          attempts++
          throw new SuperLineError('UNAUTHORIZED', 'token revoked\nsign in again')
        },
      })
      const refused = { code: 'UNAUTHORIZED', message: 'token revoked\nsign in again' }
      await expect(client.echo({ text: 'pending' })).rejects.toMatchObject(refused)
      await expect(client.echo({ text: 'later' })).rejects.toMatchObject(refused)
      expect(disconnects).toEqual([[4401, 'token revoked\nsign in again']])
      await tick(100)
      expect(attempts).toBe(1)
    })

    it('retries when authenticate fails for another reason', async () => {
      let attempts = 0
      const { srv, client, disconnects } = await boot(mode, {
        authenticate: () => {
          if (++attempts === 1) throw new Error('auth store down')
          return { role: 'user', ctx: { name: 'alice' } }
        },
      })
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      expect(await client.echo({ text: 'x' })).toEqual({ text: 'x' })
      expect(disconnects).toEqual([[1006, '']])
    })

    it('delivers what was sent before a close, then the code and reason, and reconnects', async () => {
      const { srv, client, disconnects } = await boot(mode)
      srv.implement({ user: { echo: async ({ text }) => ({ text }) } })
      const got: number[] = []
      client.on('tick', (d) => got.push(d.n))
      await client.echo({ text: 'connect' })
      const conn = srv.local.connections[0]!
      for (const n of [1, 2, 3]) conn.emit('tick', { n })
      conn.raw.close(4409, 'moved')
      await waitFor(() => disconnects.length === 1)
      expect(disconnects).toEqual([[4409, 'moved']])
      expect(got).toEqual([1, 2, 3])
      expect(await client.echo({ text: 'back' })).toEqual({ text: 'back' })
    })
  })
}

// Type-only guard: the client proxy is the typed surface.
export type _Client = SuperLineClient<typeof contract, 'user'>
