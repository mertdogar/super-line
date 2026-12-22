import { afterEach, describe, expect, it } from 'vitest'
import { defineContract, type Schema } from '@super-line/core'
import { createSuperLineClient } from '@super-line/client'
import { createSuperLineServer, type Conn, type SuperLinePlugin, type SuperLineServer } from '@super-line/server'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { waitFor } from '../../core/test/wait.js'

// passthrough Standard Schema (client package has no zod dep) — validate returns the value unchanged
const s = (): Schema =>
  ({ '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } }) as unknown as Schema

const contract = defineContract({
  shared: {
    clientToServer: { hello: { input: s(), output: s() } },
    serverToClient: { confirm: { input: s(), output: s() } },
  },
  roles: { user: {} },
})

const servers: SuperLineServer<typeof contract, { role: 'user'; ctx: {} }>[] = []
const clients: { close(): void }[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const s of servers.splice(0)) await s.close()
})

function serve(loop: ReturnType<typeof createLoopbackTransport>, onConn?: (id: string) => void) {
  const srv = createSuperLineServer(contract, {
    transports: [loop.server],
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
    onConnection: (conn) => onConn?.(conn.id),
  })
  srv.implement({ shared: { hello: async () => ({ ok: true }) }, user: {} })
  servers.push(srv)
  return srv
}

describe('client plugins (phase 1 · client pair)', () => {
  it('fires onConnect once across host + plugins, and onDisconnect on close', async () => {
    const loop = createLoopbackTransport()
    serve(loop)
    const calls: string[] = []
    const cl = createSuperLineClient(contract, {
      transport: loop.client(),
      role: 'user',
      onConnect: () => calls.push('host:connect'),
      onDisconnect: () => calls.push('host:disconnect'),
      plugins: [{ name: 'p', onConnect: () => calls.push('p:connect'), onDisconnect: () => calls.push('p:disconnect') }],
    })
    await cl.hello({})
    await waitFor(() => calls.includes('p:connect'))
    expect(calls).toEqual(['host:connect', 'p:connect']) // host first, then plugin order, once
    cl.close()
    await waitFor(() => calls.includes('p:disconnect'))
    expect(calls).toContain('host:disconnect')
  })

  it('a close reaches both sides with its code and reason', async () => {
    const loop = createLoopbackTransport()
    let conn: Conn | undefined
    const seen: Record<string, unknown[]> = {}
    const record =
      (who: string) =>
      (code: number, reason: string): void => {
        seen[who] = [code, reason]
      }
    const serverPlugin: SuperLinePlugin = {
      name: 'p',
      onDisconnect: (_conn, _ctx, code, reason) => record('server plugin')(code, reason),
    }
    const srv = createSuperLineServer(contract, {
      transports: [loop.server],
      authenticate: () => ({ role: 'user' as const, ctx: {} }),
      onConnection: (accepted) => (conn = accepted),
      onDisconnect: (_conn, _ctx, code, reason) => record('server')(code, reason),
      plugins: [serverPlugin],
    })
    srv.implement({ shared: { hello: async () => ({ ok: true }) }, user: {} })
    servers.push(srv)
    const tapped: unknown[] = []
    const cl = createSuperLineClient(contract, {
      transport: loop.client(),
      role: 'user',
      reconnectBaseMs: 1,
      onDisconnect: record('client'),
      plugins: [
        {
          name: 'p',
          onDisconnect: record('client plugin'),
          onClientSideEvent: (event) => {
            if (event.k === 'conn' && event.phase === 'close') tapped.push([event.code, event.reason])
          },
        },
      ],
    })
    clients.push(cl)
    await cl.hello({})
    const everyone = (close: unknown[]) => ({ client: close, 'client plugin': close, server: close, 'server plugin': close })

    conn!.raw.close(4409, 'moved')
    expect(seen).toEqual(everyone([4409, 'moved']))

    await cl.hello({})
    conn!.raw.close(4409)
    expect(seen).toEqual(everyone([4409, '']))
    expect(tapped).toEqual([[4409, 'moved'], [4409, '']])
  })

  it('a client plugin implement handler answers a server→client request', async () => {
    const loop = createLoopbackTransport()
    let connId = ''
    const srv = serve(loop, (id) => (connId = id))
    const cl = createSuperLineClient(contract, {
      transport: loop.client(),
      role: 'user',
      plugins: [{ name: 'p', implement: { confirm: async (input) => ({ ok: (input as { q: string }).q === 'go' }) } }],
    })
    clients.push(cl)
    await cl.hello({})
    await waitFor(() => connId !== '')
    expect(await srv.toConn(connId).request('confirm', { q: 'go' })).toEqual({ ok: true })
  })

  it('throws when two sources implement the same server→client handler', () => {
    const loop = createLoopbackTransport()
    expect(() =>
      createSuperLineClient(contract, {
        transport: loop.client(),
        role: 'user',
        plugins: [
          { name: 'a', implement: { confirm: async () => ({ ok: true }) } },
          { name: 'b', implement: { confirm: async () => ({ ok: false }) } },
        ],
      }),
    ).toThrow(/duplicate server→client handler.*confirm/i)
  })

})
