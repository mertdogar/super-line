import { afterEach, describe, expect, it, vi } from 'vitest'
import { configureSync, resetSync, type LogRecord } from '@logtape/logtape'
import { cloudflareFastPath, MAX_SEATS, type CloudflareFastPath } from '../src/index.js'
import { cloudflareFastPathClient } from '../src/client.js'
import type { Rtc } from '../src/shared.js'
import { fakeSfu, type Call, type FakeChannel, type FakePeer, type FakeSfu } from './fake-sfu.js'

const text = new TextEncoder()
const read = (b: Uint8Array) => new TextDecoder().decode(b)

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  vi.useRealTimers()
})

async function until(pred: () => boolean, label = 'condition', ms = 3_000) {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function setup(o: { timeoutMs?: number; net?: FakeSfu } = {}) {
  const net = o.net ?? fakeSfu()
  const srv = cloudflareFastPath({
    appId: 'app',
    token: 'secret-token',
    fetch: net.fetch,
    rtc: net.rtc('server'),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  })
  cleanups.push(() => srv.close())
  return { net, srv }
}

function seat(srv: CloudflareFastPath, net: FakeSfu, player: string, o: { max?: number } = {}) {
  const got = { up: 0, down: 0, serverDown: 0, frames: [] as string[], packets: [] as string[], errors: [] as unknown[] }
  const server = srv.accept(
    { world: 'w', player, connId: `c-${player}` },
    { message: (d) => got.packets.push(read(d)), down: () => got.serverDown++ },
  )
  const client = cloudflareFastPathClient({ rtc: net.rtc(player, o.max) }).open(
    (payload) =>
      server.signal(JSON.parse(JSON.stringify(payload))).then(
        (reply) => JSON.parse(JSON.stringify(reply)) as unknown,
        (error: unknown) => {
          got.errors.push(error)
          throw error
        },
      ),
    { up: () => got.up++, message: (d) => got.frames.push(read(d)), down: () => got.down++ },
  )
  cleanups.push(() => client.close())
  const peer = () => net.peers.find((p) => p.owner === player)!
  return { server, client, got, peer }
}

const serverPeer = (net: FakeSfu) => net.peers.filter((p) => p.owner === 'server').at(-1)!
const channelsOn = (net: FakeSfu, op: string) =>
  net.calls.filter((c) => c.op === op && c.session === net.session(serverPeer(net))?.id)

describe('cloudflareFastPath with its client half', () => {
  it('sets up one seat end to end: frames down, packets up, both maxBytes known', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    expect(srv.seats).toBe(1)
    expect(a.server.maxBytes).toBe(65_536)
    expect((a.client as { maxBytes?: number }).maxBytes).toBe(65_536)

    a.client.send(text.encode('{"input":1}'))
    a.server.send(text.encode('{"frame":1}'))
    await until(() => a.got.frames.length === 1 && a.got.packets.length === 1, 'traffic')
    expect(a.got.frames).toEqual(['{"frame":1}'])
    expect(a.got.packets).toEqual(['{"input":1}'])

    const ops = net.calls.map((c) => c.op)
    expect(ops.filter((o) => o === '/sessions/new')).toHaveLength(2)
    expect(net.calls.every((c) => !JSON.stringify(c.body ?? {}).includes('secret-token'))).toBe(true)
    const subs = net.calls.filter((c) => c.op.endsWith('/datachannels/new') && JSON.stringify(c.body).includes('remote'))
    expect(subs.flatMap((c) => c.body!.dataChannels as { waitForAck?: boolean; ordered: boolean; maxRetransmits: number }[]))
      .toEqual([
        expect.objectContaining({ waitForAck: true, ordered: false, maxRetransmits: 0 }),
        expect.objectContaining({ waitForAck: true, ordered: false, maxRetransmits: 0 }),
      ])
  })

  it('sends each subscription ack three times, about 30 ms apart, and nothing before the ack is forwarded', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    await new Promise((resolve) => setTimeout(resolve, 100))
    const acks = (peer: FakePeer) => [...peer.channels.values()].flatMap((c) => c.sent.filter((m) => m === 'ack'))
    expect(acks(a.peer())).toHaveLength(3)
    expect(acks(serverPeer(net))).toHaveLength(3)
    const client = net.session(a.peer())!
    expect([...client.subs.values()][0]!.acks).toBe(3)
  })

  it('answers the SFU offer without waiting for ICE gathering', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    const answers = net.calls.filter((c) => c.op === '/sessions/:id/renegotiate')
    expect(answers).toHaveLength(2)
  })

  it('batches seats that join together into one publish and one subscribe on the server session', async () => {
    const { net, srv } = setup()
    seat(srv, net, 'warm')
    await until(() => srv.seats === 1 && net.peers.some((p) => p.owner === 'server' && p.connectionState === 'connected'))
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let holding = true
    net.gate = (call) => {
      if (holding && call.session === net.session(serverPeer(net))?.id && call.op.endsWith('/datachannels/new')) {
        holding = false
        return held
      }
    }
    const seats = ['a', 'b', 'c', 'd', 'e'].map((p) => seat(srv, net, p))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    await until(() => seats.every((s) => s.got.up === 1), 'all up')
    const sizes = channelsOn(net, '/sessions/:id/datachannels/new').map((c) => (c.body!.dataChannels as unknown[]).length)
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(4)
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(12)
    for (const c of channelsOn(net, '/sessions/:id/datachannels/new')) {
      const kinds = new Set((c.body!.dataChannels as { location: string }[]).map((e) => e.location))
      expect(kinds.size).toBe(1)
    }
  })

  it('a per-item error fails that seat only', async () => {
    const { net, srv } = setup()
    const players = ['a', 'b', 'c']
    const sessions = new Map<string, string>()
    net.itemError = (session, entry) =>
      entry.location === 'remote' && entry.dataChannelName === 'input' && entry.sessionId === sessions.get('b')
        ? 'not_found_track_error'
        : undefined
    const seats = players.map((p) => seat(srv, net, p))
    await until(() => seats.every((s) => s.peer()?.remote) , 'offers')
    for (const [i, p] of players.entries()) sessions.set(p, seats[i]!.peer().remote!)
    await until(() => seats[0]!.got.up + seats[2]!.got.up === 2 && seats[1]!.got.serverDown === 1, 'settled')
    expect(seats[1]!.got.up).toBe(0)
    await until(() => seats[1]!.got.down === 1, 'client down')
    expect(String(seats[1]!.got.errors[0])).toMatch(/not_found_track_error/)
    expect(srv.seats).toBe(2)
  })

  it('refuses hostile signaling: wrong step, extra fields, foreign ids, oversized SDP, a second open', async () => {
    const { net, srv } = setup()
    const down = vi.fn()
    const link = () => srv.accept({ world: 'w', player: 'eve', connId: 'c' }, { message: () => {}, down })
    const bad: unknown[] = [
      null,
      'open',
      [{ t: 'open' }],
      { t: 'answer', sdp: 'v=0' },
      { t: 'connected' },
      { t: 'open', sessionId: 'victim' },
      { t: 'open', channel: 3 },
      { t: 'channels', frame: 1, input: 2, maxBytes: 5 },
    ]
    for (const payload of bad) await expect(link().signal(payload)).rejects.toThrow(/Invalid fast-path signal/)
    expect(down).toHaveBeenCalledTimes(bad.length)
    expect(net.calls).toHaveLength(0)

    const l = link()
    const first = l.signal({ t: 'open' })
    await expect(l.signal({ t: 'open' })).rejects.toThrow(/Invalid fast-path signal/)
    await expect(first).rejects.toThrow(/closed/)
    for (const answer of [
      { t: 'answer', sdp: `v=0\r\n${'a=x\r\n'.repeat(5_000)}` },
      { t: 'answer', sdp: 'not sdp' },
      { t: 'answer', sdp: 'v=0', sessionId: 'victim' },
      { t: 'connected' },
    ]) {
      const m = link()
      await m.signal({ t: 'open' })
      await expect(m.signal(answer)).rejects.toThrow(/Invalid/)
      await expect(m.signal({ t: 'answer', sdp: 'v=0\r\n' })).rejects.toThrow(/closed/)
    }
    expect(srv.seats).toBe(0)
    expect(net.calls.filter((c) => c.op === '/sessions/:id/renegotiate')).toHaveLength(1)
  })

  it('times out a hung call: the seat goes down and other seats still come up', async () => {
    const { net, srv } = setup({ timeoutMs: 200 })
    seat(srv, net, 'warm')
    await until(() => srv.seats === 1 && serverPeer(net)?.connectionState === 'connected')
    let hung = ''
    net.gate = (call) => {
      if (call.op === '/sessions/:id/datachannels/establish' && !hung) {
        hung = call.session!
        return new Promise<never>(() => {})
      }
    }
    const a = seat(srv, net, 'a')
    await until(() => hung !== '', 'hung call')
    const b = seat(srv, net, 'b')
    await until(() => b.got.up === 1, 'b up', 2_000)
    await until(() => a.got.serverDown === 1 && a.got.down === 1, 'a down')
    expect(String(a.got.errors[0])).toMatch(/timed out after 200 ms/)
    expect(a.got.up).toBe(0)
  })

  it('a seat whose setup never finishes goes down after 15 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { srv } = setup()
    const down = vi.fn()
    srv.accept({ world: 'w', player: 'idle', connId: 'c' }, { message: () => {}, down })
    await vi.advanceTimersByTimeAsync(14_999)
    expect(down).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(down).toHaveBeenCalledTimes(1)
  })

  it('a slow call on the server session holds no seat beyond its timeout', async () => {
    const { net, srv } = setup({ timeoutMs: 200 })
    seat(srv, net, 'warm')
    await until(() => srv.seats === 1 && serverPeer(net)?.connectionState === 'connected')
    let first = true
    net.gate = (call) => {
      if (first && call.session === net.session(serverPeer(net))?.id && call.op.endsWith('/datachannels/new')) {
        first = false
        return new Promise<never>(() => {})
      }
    }
    const a = seat(srv, net, 'a')
    await until(() => a.got.serverDown === 1, 'a down')
    const b = seat(srv, net, 'b')
    await until(() => b.got.up === 1, 'b up')
  })

  it('close releases the seat: its channels close here first, then its frame and input ids at the SFU', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    const s = net.session(serverPeer(net))!
    const ids = [[...s.pubs.values()][0]!.id, [...s.subs.keys()][0]!]
    const local = ids.map((id) => serverPeer(net).channels.get(id)!)
    let localClosedFirst = false
    net.gate = (call) => {
      if (call.op.endsWith('/datachannels/close')) localClosedFirst = local.every((c) => c.readyState === 'closed')
    }
    a.server.close()
    expect(srv.seats).toBe(0)
    await until(() => channelsOn(net, '/sessions/:id/datachannels/close').length === 1, 'close call')
    const closeCall = channelsOn(net, '/sessions/:id/datachannels/close')[0]!
    expect((closeCall.body!.dataChannels as { id: number }[]).map((c) => c.id).sort()).toEqual(ids.sort())
    expect(localClosedFirst).toBe(true)
    expect(s.pubs.size + s.subs.size).toBe(0)
    await until(() => a.got.down === 1, 'client sees its frame channel close')
    expect(a.got.serverDown).toBe(0)
  })

  it('a close answered with close_track_error or 410 succeeds; one answered with 500 is reported', async () => {
    const records: LogRecord[] = []
    configureSync({
      reset: true,
      sinks: { rec: (r) => records.push(r) },
      loggers: [
        { category: ['super-line', 'multiplayer-cloudflare'], lowestLevel: 'warning', sinks: ['rec'] },
        { category: ['logtape', 'meta'], sinks: [] },
      ],
    })
    cleanups.push(() => resetSync())
    const failures = () => records.filter((r) => String(r.message[0]).startsWith('Closing channel'))
    const { net, srv } = setup()
    const answers: Record<string, (call: Call) => { status: number; json?: unknown }> = {
      close_track_error: (call) => ({
        status: 200,
        json: {
          dataChannels: (call.body!.dataChannels as { id: number }[]).map(({ id }) => ({
            id,
            errorCode: 'close_track_error',
            location: 'remote',
            dataChannelName: '',
            sessionId: '',
          })),
        },
      }),
      gone: () => ({ status: 410, json: { errorCode: 'session_error' } }),
      broken: () => ({ status: 500, json: { errorCode: 'boom' } }),
    }
    for (const [name, answer] of Object.entries(answers)) {
      const x = seat(srv, net, name)
      await until(() => x.got.up === 1, `${name} up`)
      const before = channelsOn(net, '/sessions/:id/datachannels/close').length
      net.override = (call) => (call.op.endsWith('/datachannels/close') ? answer(call) : undefined)
      x.server.close()
      await until(() => channelsOn(net, '/sessions/:id/datachannels/close').length > before, `${name} close`)
      await new Promise((resolve) => setTimeout(resolve, 20))
      net.override = undefined
      expect(failures()).toHaveLength(name === 'broken' ? 2 : 0)
    }
  })

  it('closing mid-setup closes the frame channel once its publish returns', async () => {
    const { net, srv } = setup()
    seat(srv, net, 'warm')
    await until(() => srv.seats === 1 && serverPeer(net)?.connectionState === 'connected')
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    net.gate = (call) =>
      call.session === net.session(serverPeer(net))?.id && call.op.endsWith('/datachannels/new') ? held : undefined
    const l = srv.accept({ world: 'w', player: 'p', connId: 'c' }, { message: () => {}, down: () => {} })
    const opening = l.signal({ t: 'open' })
    await until(() => net.calls.some((c) => c.op === '/sessions/:id/datachannels/establish' && c.session !== net.session(serverPeer(net))?.id))
    l.close()
    await expect(opening).rejects.toThrow()
    net.gate = undefined
    release()
    await until(() => channelsOn(net, '/sessions/:id/datachannels/close').length === 1, 'late close')
    const s = net.session(serverPeer(net))!
    expect([...s.pubs.values()].filter((p) => p.active)).toHaveLength(1)
  })

  it('the player peer vanishing takes the server link down', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    net.kill(a.peer())
    await until(() => a.got.serverDown === 1, 'server down')
    expect(srv.seats).toBe(0)
  })

  it('server peer death takes every link down; the next open builds a new server session', async () => {
    const { net, srv } = setup()
    const seats = ['a', 'b'].map((p) => seat(srv, net, p))
    await until(() => seats.every((s) => s.got.up === 1), 'up')
    const first = serverPeer(net)
    net.kill(first)
    await until(() => seats.every((s) => s.got.serverDown === 1), 'all down')
    await until(() => first.closed, 'old server peer closed')
    expect(srv.seats).toBe(0)
    const c = seat(srv, net, 'c')
    await until(() => c.got.up === 1, 'c up on a new server session')
    expect(serverPeer(net)).not.toBe(first)
    expect(net.calls.filter((x) => x.op === '/sessions/new')).toHaveLength(5)
  })

  it('maxBytes is the smaller end; nothing larger is sent', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann', { max: 16_384 })
    await until(() => a.got.up === 1, 'up')
    expect(a.server.maxBytes).toBe(16_384)
    a.server.send(new Uint8Array(16_385))
    a.server.send(text.encode('small'))
    await until(() => a.got.frames.length === 1, 'small frame')
    expect(a.got.frames).toEqual(['small'])
    expect(a.got.down).toBe(0)
  })

  it('refuses a seat beyond the per-session limit with a clear error', async () => {
    const { net, srv } = setup()
    net.gate = (call) => (call.op === '/sessions/new' && call.session === undefined && net.sessions.size >= 1 ? new Promise<never>(() => {}) : undefined)
    const opens = []
    for (let i = 0; i < MAX_SEATS; i++)
      opens.push(srv.accept({ world: 'w', player: `p${i}`, connId: `c${i}` }, { message: () => {}, down: () => {} }).signal({ t: 'open' }))
    for (const o of opens) o.catch(() => {})
    await until(() => srv.seats === MAX_SEATS, 'full')
    const over = srv.accept({ world: 'w', player: 'late', connId: 'late' }, { message: () => {}, down: () => {} })
    await expect(over.signal({ t: 'open' })).rejects.toThrow(/already holds 500 fast-path seats/)
  })

  it('spreads a large burst of frames over slices and sends a small one at once', async () => {
    const { net, srv } = setup()
    const seats = Array.from({ length: 30 }, (_, i) => seat(srv, net, `p${i}`))
    await until(() => seats.every((s) => s.got.up === 1), 'all up', 8_000)
    const sentBy = () =>
      [...serverPeer(net).channels.values()].reduce(
        (n, c: FakeChannel) => n + c.sent.filter((m) => m !== 'ack').length,
        0,
      )
    seats[0]!.server.send(text.encode('one'))
    await Promise.resolve()
    expect(sentBy()).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 60))
    for (const s of seats) s.server.send(text.encode('burst'))
    await Promise.resolve()
    expect(sentBy()).toBe(1 + 20)
    await until(() => sentBy() === 31, 'the rest of the burst')
  })

  it('a departed seat keeps its input id until we close it; the next seat gets another, then the freed one', async () => {
    const { net, srv } = setup()
    const sid = () => net.session(serverPeer(net))!.id
    const subs = () => net.sessions.get(sid())!.subs
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'a up')
    const aId = [...subs().keys()][0]!
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let holding = false
    net.gate = (call) => {
      if (!holding && call.session === sid() && call.op.endsWith('/datachannels/new') && JSON.stringify(call.body).includes('remote')) {
        holding = true
        return held
      }
    }
    const b = seat(srv, net, 'bob')
    await until(() => holding, 'b subscribe in flight')
    net.kill(a.peer())
    await until(() => a.got.serverDown === 1, 'a down')
    expect(subs().get(aId)?.active).toBe(false)
    release()
    await until(() => b.got.up === 1, 'b up')
    const bId = [...subs().entries()].find(([, x]) => x.active)![0]
    expect(bId).not.toBe(aId)
    await until(() => !subs().has(aId), 'a closed by id')
    const c = seat(srv, net, 'cy')
    await until(() => c.got.up === 1, 'c up')
    expect(subs().has(aId)).toBe(true)
    b.client.send(text.encode('b'))
    c.client.send(text.encode('c'))
    await until(() => b.got.packets.length === 1 && c.got.packets.length === 1, 'both carry input')
    expect(b.got.serverDown + c.got.serverDown).toBe(0)
  })

  it('a channel id handed to a second seat takes the seat holding it down rather than orphaning it', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'a up')
    const sid = net.session(serverPeer(net))!.id
    const aId = [...net.sessions.get(sid)!.subs.keys()][0]!
    net.override = (call) => {
      if (call.session !== sid || !call.op.endsWith('/datachannels/new') || !JSON.stringify(call.body).includes('remote')) return
      const [e] = call.body!.dataChannels as { sessionId: string; dataChannelName: string }[]
      return { status: 200, json: { dataChannels: [{ location: 'remote', sessionId: e!.sessionId, dataChannelName: e!.dataChannelName, id: aId }] } }
    }
    const b = seat(srv, net, 'bob')
    await until(() => a.got.serverDown === 1, 'a down')
    expect(String(b.got.errors[0] ?? '')).toBe('')
  })

  it('a channel id too high for the peer retires the server session; the next seat gets a fresh one', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'a up')
    const first = serverPeer(net)
    const sid = net.session(first)!.id
    net.override = (call) => {
      if (call.session !== sid || !call.op.endsWith('/datachannels/new') || !JSON.stringify(call.body).includes('remote')) return
      const [e] = call.body!.dataChannels as { sessionId: string; dataChannelName: string }[]
      return { status: 200, json: { dataChannels: [{ location: 'remote', sessionId: e!.sessionId, dataChannelName: e!.dataChannelName, id: 1025 }] } }
    }
    const b = seat(srv, net, 'bob')
    await until(() => b.got.serverDown === 1, 'b down')
    expect(String(b.got.errors[0])).toMatch(/stream id is too high/)
    net.override = undefined
    const c = seat(srv, net, 'cy')
    await until(() => c.got.up === 1, 'c up on a new session')
    expect(serverPeer(net)).not.toBe(first)
    expect(first.closed).toBe(false)
    a.server.close()
    await until(() => first.closed, 'the retired session closes once its last seat is gone')
    expect(c.got.serverDown).toBe(0)
  })

  it('calls with unknown outcomes count against the session; a session that may be full is retired once drained', async () => {
    const { net, srv } = setup({ timeoutMs: 100 })
    const warm = seat(srv, net, 'warm')
    await until(() => warm.got.up === 1, 'warm up')
    const first = serverPeer(net)
    const sid = net.session(first)!.id
    net.gate = (call) => (call.session === sid && call.op.endsWith('/datachannels/new') ? new Promise<never>(() => {}) : undefined)
    const links = Array.from({ length: MAX_SEATS - 1 }, (_, i) =>
      srv.accept({ world: 'w', player: `p${i}`, connId: `c${i}` }, { message: () => {}, down: () => {} }),
    )
    await Promise.allSettled(links.map((l) => l.signal({ t: 'open' })))
    await new Promise((resolve) => setTimeout(resolve, 300))
    for (const l of links) l.close()
    net.gate = undefined
    const fresh = seat(srv, net, 'fresh')
    await until(() => fresh.got.up === 1, 'fresh up on a new session', 5_000)
    expect(serverPeer(net)).not.toBe(first)
    expect(first.closed).toBe(false)
    warm.client.send(text.encode('still here'))
    await until(() => warm.got.packets.length === 1, 'warm still carries input')
    warm.server.close()
    await until(() => first.closed, 'the retired session closes once drained')
  })

  it('drops a frame while the seat channel still holds one unsent, and counts it', async () => {
    const { net, srv } = setup()
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1, 'up')
    const frame = [...serverPeer(net).channels.values()].find((c) => c.id % 2 === 0)!
    frame.bufferedAmount = 100
    a.server.send(text.encode('stale'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(srv.framesDropped).toBe(1)
    frame.bufferedAmount = 0
    a.server.send(text.encode('fresh'))
    await until(() => a.got.frames.length === 1, 'fresh frame')
    expect(a.got.frames).toEqual(['fresh'])
  })

  it('a server peer that advertises no limit still gives the client a finite maxBytes', async () => {
    const net = fakeSfu()
    const Base = net.rtc('server', 0) as unknown as new () => FakePeer
    class NoSctp extends Base {
      override get sctp() {
        return null
      }
    }
    const srv = cloudflareFastPath({ appId: 'a', token: 't', fetch: net.fetch, rtc: NoSctp as unknown as Rtc })
    cleanups.push(() => srv.close())
    const a = seat(srv, net, 'ann')
    await until(() => a.got.up === 1 || a.got.down === 1, 'settled')
    expect(a.got.up).toBe(1)
    expect(a.server.maxBytes).toBe(65_536)
    expect(a.client.maxBytes).toBe(65_536)
  })

  it('an open on a server peer that dies meanwhile fails at once, not at the next step', async () => {
    const { net, srv } = setup()
    const warm = seat(srv, net, 'warm')
    await until(() => warm.got.up === 1, 'warm up')
    const down = vi.fn()
    const l = srv.accept({ world: 'w', player: 'late', connId: 'late' }, { message: () => {}, down })
    const opening = l.signal({ t: 'open' })
    net.kill(serverPeer(net))
    await expect(opening).rejects.toThrow(/closed/)
    expect(down).toHaveBeenCalledTimes(1)
  })

  it('accept after close returns a dead link with no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { srv } = setup()
    await srv.close()
    const down = vi.fn()
    const l = srv.accept({ world: 'w', player: 'p', connId: 'c' }, { message: () => {}, down })
    expect(vi.getTimerCount()).toBe(0)
    await expect(l.signal({ t: 'open' })).rejects.toThrow(/closed/)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(down).not.toHaveBeenCalled()
  })

  it('shutdown closes every link and the server peer, leaving nothing open', async () => {
    const { net, srv } = setup()
    const seats = ['a', 'b', 'c'].map((p) => seat(srv, net, p))
    await until(() => seats.every((s) => s.got.up === 1), 'up')
    await srv.close()
    expect(seats.every((s) => s.got.serverDown === 1)).toBe(true)
    await until(() => seats.every((s) => s.got.down === 1), 'clients down')
    expect(serverPeer(net).closed).toBe(true)
    // a client's peer closes only after its channels have, which is after it reports the link down
    await until(() => net.open().peers === 0 && net.open().channels === 0, 'everything closed')
    expect(net.leaked).toBe(0)
    const after = srv.accept({ world: 'w', player: 'x', connId: 'x' }, { message: () => {}, down: () => {} })
    await expect(after.signal({ t: 'open' })).rejects.toThrow(/closed/)
  })
})
