import { afterEach, describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract, jsonSerializer, type Serializer } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { waitFor } from '../../core/test/wait.js'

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

// A binary stand-in for msgpack: JSON bytes behind a marker byte. Neither side can read the other's frames.
const MARK = 0xc1
const encoder = new TextEncoder()
const decoder = new TextDecoder()
function binary(): Serializer & { encoded: number } {
  const self = {
    encoded: 0,
    encode: (value: unknown) => {
      self.encoded++
      const body = encoder.encode(JSON.stringify(value))
      const out = new Uint8Array(body.length + 1)
      out[0] = MARK
      out.set(body, 1)
      return out
    },
    decode: (data: string | Uint8Array) => {
      if (typeof data === 'string' || data[0] !== MARK) throw new Error('not binary')
      return JSON.parse(decoder.decode(data.subarray(1)))
    },
  }
  return self
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

function boot() {
  const loopback = createLoopbackTransport()
  const serverBinary = binary()
  const srv = createSuperLineServer(contract, {
    transports: [loopback.server],
    serializers: { bin: serverBinary },
    authenticate: () => ({ role: 'user' as const, ctx: {} }),
  })
  srv.implement({ user: { echo: async ({ text }) => ({ text: text.toUpperCase() }) } })
  cleanups.push(() => srv.close())
  const connect = (encoding?: string, serializer: Serializer = jsonSerializer) => {
    const client = createSuperLineClient(contract, {
      transport: loopback.client(),
      role: 'user',
      serializer,
      ...(encoding ? { params: { encoding } } : {}),
      reconnect: false,
    })
    cleanups.unshift(() => client.close())
    return client
  }
  return { srv, connect, serverBinary }
}

describe('per-connection serializers', () => {
  it('answers each connection in the encoding it asked for', async () => {
    const { connect } = boot()
    const plain = connect()
    const packed = connect('bin', binary())
    expect(await plain.echo({ text: 'a' })).toEqual({ text: 'A' })
    expect(await packed.echo({ text: 'b' })).toEqual({ text: 'B' })
  })

  it('delivers an event and a topic publish to both encodings', async () => {
    const { srv, connect, serverBinary } = boot()
    const plain = connect()
    const packed = connect('bin', binary())
    const packedToo = connect('bin', binary())
    const got: string[] = []
    plain.on('tick', (d) => got.push(`plain tick ${d.n}`))
    packed.on('tick', (d) => got.push(`packed tick ${d.n}`))
    const subs = [
      plain.subscribe('feed', (d) => got.push(`plain feed ${d.v}`)),
      packed.subscribe('feed', (d) => got.push(`packed feed ${d.v}`)),
      packedToo.subscribe('feed', (d) => got.push(`packedToo feed ${d.v}`)),
    ]
    await Promise.all(subs.map((sub) => sub.ready))
    for (const conn of srv.local.connections) conn.emit('tick', { n: 1 })
    const before = serverBinary.encoded
    srv.forRole('user').publish('feed', { v: 2 })
    await waitFor(() => got.length === 5)
    expect(got.sort()).toEqual(['packed feed 2', 'packed tick 1', 'packedToo feed 2', 'plain feed 2', 'plain tick 1'])
    expect(serverBinary.encoded - before).toBe(1) // one re-encode for the fan-out, not one per connection
  })

  it('refuses an encoding the server does not have', async () => {
    const { srv, connect } = boot()
    const client = connect('cbor')
    await expect(client.echo({ text: 'a' })).rejects.toMatchObject({ code: 'DISCONNECTED' })
    expect(srv.local.connections).toHaveLength(0)
  })
})
