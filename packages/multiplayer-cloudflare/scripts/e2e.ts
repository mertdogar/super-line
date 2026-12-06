// A manual end-to-end run against the real Cloudflare Realtime SFU, kept out of the test lanes because it needs
// credentials and the network. A plugin-multiplayer world runs here with the server half; N clients in this process
// use the client half through node-datachannel's polyfill.
//
//   REALTIME_SFU_APP_ID=… REALTIME_SFU_BEARER_TOKEN=… pnpm e2e --clients 10 --seconds 15
//
// With --churn, players keep joining and dropping their peer for the whole run while the steady ones play on, and a
// few more steady players join meanwhile: the steady ones must lose no input and never leave the fast path.
//
// Exits 0 when every check passed and the process then ended on its own (nothing left open), 1 otherwise.

import { parseArgs } from 'node:util'
import { RTCPeerConnection } from 'node-datachannel/polyfill'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { createSuperLineClient } from '@super-line/client'
import { createLoopbackTransport } from '@super-line/transport-loopback'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract, type FastPathClient } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { multiplayerClient, type World } from '@super-line/plugin-multiplayer/client'
import { cloudflareFastPath } from '../src/index.js'
import { cloudflareFastPathClient } from '../src/client.js'
import { shut } from '../src/shared.js'

const { values } = parseArgs({
  options: {
    clients: { type: 'string', default: '1' },
    seconds: { type: 'string', default: '10' },
    churn: { type: 'boolean', default: false },
  },
})
const CLIENTS = Number(values.clients)
const SECONDS = Number(values.seconds)
const CHURN = values.churn
const appId = process.env.REALTIME_SFU_APP_ID
const token = process.env.REALTIME_SFU_BEARER_TOKEN
if (!appId || !token) {
  console.error('Set REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN')
  process.exit(1)
}

const arena = defineWorld({
  state: z.object({
    players: z.record(z.string(), z.object({ x: z.number(), y: z.number() })),
    ticks: z.number(),
  }),
  command: z.discriminatedUnion('type', [
    z.object({ type: z.literal('move'), dx: z.number() }),
    z.object({ type: z.literal('wave') }),
  ]),
  maxPlayers: 64,
  tickRate: 20,
  sendRate: 20,
  initialState: () => ({ players: {} as Record<string, { x: number; y: number }>, ticks: 0 }),
  fast: (command) => command.type === 'move',
  onJoin(state, { player }) {
    state.players[player] = { x: 0, y: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player }) {
    if (command.type === 'move') state.players[player]!.x += command.dx
  },
  onTick(state, { tick }) {
    state.ticks = tick
    for (const p of Object.values(state.players)) p.y = (p.y + 1) % 100
  },
})

const fragment = multiplayerContract(arena)
const contract = defineContract({ roles: { user: {} }, plugins: [fragment] })

const started = performance.now()
const at = () => `${((performance.now() - started) / 1000).toFixed(2)}s`
const say = (...args: unknown[]) => console.log(`[${at()}]`, ...args)
const failures: string[] = []
const check = (ok: boolean, what: string) => {
  say(ok ? 'PASS' : 'FAIL', what)
  if (!ok) failures.push(what)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await pred()) return true
    await sleep(25)
  }
  return pred()
}

/** node-datachannel's polyfill, counting what is created and what reports closed. */
type Pc = globalThis.RTCPeerConnection
const open = { peers: new Set<Pc>(), channels: new Set<RTCDataChannel>() }
class Tracked extends (RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection) {
  constructor(config?: RTCConfiguration) {
    super(config)
    open.peers.add(this)
    this.addEventListener('datachannel', (e) => track((e as RTCDataChannelEvent).channel))
  }
  override createDataChannel(label: string, init?: RTCDataChannelInit): RTCDataChannel {
    return track(super.createDataChannel(label, init))
  }
  override close(): void {
    open.peers.delete(this)
    super.close()
  }
}
const track = (dc: RTCDataChannel): RTCDataChannel => {
  open.channels.add(dc)
  dc.addEventListener('close', () => open.channels.delete(dc))
  return dc
}

const fast = cloudflareFastPath({ appId, token, rtc: Tracked })
const loopback = createLoopbackTransport()
const kit = multiplayer({ world: arena, onlyWorld: null, authorize: () => true, fastPath: fast, stats: true })
const srv = createSuperLineServer(contract, {
  transports: [loopback.server],
  collections: memoryCollections(),
  authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
  identify: (conn) => (conn.ctx as { user: string }).user,
  plugins: [kit.plugin],
})

interface Player {
  name: string
  client: { close(): void }
  mp?: { close(): void }
  world?: World<typeof arena>
  frames: { whole: number; patch: number; bytes: number[] }
  upMs?: number
  moves: number
  handled: number
  offFast: number
  peers: { pc: Pc; channels: RTCDataChannel[] }[]
}

/** The client half, with a tap that sorts what arrives on the fast path into whole frames and patches. */
const tapped = (p: Player): FastPathClient => {
  class Own extends Tracked {
    readonly mine = { pc: this as Pc, channels: [] as RTCDataChannel[] }
    constructor(config?: RTCConfiguration) {
      super(config)
      p.peers.push(this.mine)
    }
    override createDataChannel(label: string, init?: RTCDataChannelInit): RTCDataChannel {
      const dc = super.createDataChannel(label, init)
      this.mine.channels.push(dc)
      return dc
    }
  }
  const inner = cloudflareFastPathClient({ rtc: Own })
  return {
    open(signal, on) {
      return inner.open(signal, {
        ...on,
        message(data) {
          const f = JSON.parse(new TextDecoder().decode(data)) as { patch?: unknown }
          if (f.patch !== undefined) p.frames.patch++
          else p.frames.whole++
          p.frames.bytes.push(data.byteLength)
          on.message(data)
        },
      })
    },
  }
}

const players: Player[] = []
const churners: Player[] = []
const join = async (name: string, list = players): Promise<Player> => {
  const client = createSuperLineClient(contract, { transport: loopback.client(), role: 'user', params: { user: name } })
  const p: Player = { name, client, frames: { whole: 0, patch: 0, bytes: [] }, moves: 0, handled: 0, offFast: 0, peers: [] }
  list.push(p)
  const mp = multiplayerClient(client, fragment, { fastPath: tapped(p) })
  p.mp = mp
  const t0 = performance.now()
  p.world = await mp.join('arena')
  if (await until(() => p.world!.stats().fastPath, 20_000)) p.upMs = performance.now() - t0
  say(`${name}: fast path ${p.upMs === undefined ? 'NOT up after 20 s' : `up in ${Math.round(p.upMs)} ms`}`)
  return p
}

/** Join, play a moment, then drop the peer without a word (the SFU sees it vanish), and leave; again and again. */
const churn = async (end: number): Promise<number> => {
  let rounds = 0
  for (; Date.now() < end; rounds++) {
    const p = await join(`churn${rounds}`, churners)
    await sleep(1_000 + Math.random() * 2_000)
    const peer = p.peers.at(-1)
    if (peer) await shut(peer.channels, peer.pc)
    await sleep(300)
    p.mp?.close()
    p.client.close()
  }
  return rounds
}

try {
  say(`${CLIENTS} client(s), two connecting at a time, ${SECONDS} s steady`)
  const names = Array.from({ length: CLIENTS }, (_, i) => `bot${i}`)
  const pool = async () => {
    for (let name = names.shift(); name; name = names.shift()) await join(name)
  }
  await Promise.all([pool(), pool()])
  check(players.every((p) => p.upMs !== undefined), `every client's fast path came up (world.stats().fastPath)`)
  const ups = players.flatMap((p) => (p.upMs === undefined ? [] : [p.upMs])).sort((a, b) => a - b)
  say(`join-to-fast-path ms: min ${Math.round(ups[0] ?? NaN)} median ${Math.round(ups[ups.length >> 1] ?? NaN)} max ${Math.round(ups.at(-1) ?? NaN)}`)

  for (const p of players) p.frames = { whole: 0, patch: 0, bytes: [] }
  const initial = players.length
  const mover = setInterval(() => {
    for (const p of players) {
      if (p.upMs === undefined) continue
      if (!p.world?.stats().fastPath) {
        p.offFast++
        continue
      }
      p.moves++
      p.world.send({ type: 'move', dx: 1 }).then(
        (r) => {
          if ('handled' in r && r.handled) p.handled++
        },
        () => {},
      )
    }
  }, 100)
  if (CHURN) {
    const end = Date.now() + SECONDS * 1000
    const late = async () => {
      for (let i = 0; i < 2 && Date.now() < end - 5_000; i++) {
        await sleep(4_000)
        await join(`late${i}`)
      }
    }
    const [rounds] = await Promise.all([churn(end), late()])
    say(`churn: ${rounds} players joined, dropped their peer and left; ${players.length - initial} steady players joined meanwhile`)
  } else await sleep(SECONDS * 1000)
  clearInterval(mover)
  await sleep(500)

  const world = await kit.worlds.get('arena')
  for (const p of players) {
    const s = p.world!.stats()
    const sizes = [...p.frames.bytes].sort((a, b) => a - b)
    say(
      `${p.name}: fastPath=${s.fastPath} frames whole=${p.frames.whole} patch=${p.frames.patch} ` +
        `bytes median=${sizes[sizes.length >> 1] ?? 0} max=${sizes.at(-1) ?? 0} lost=${s.fastFramesLost} ` +
        `fallbacks=${s.fastFallbacks} moves sent=${p.moves} handled=${p.handled} server x=${world!.state.players[p.name]?.x}`,
    )
  }
  const expected = SECONDS * 20
  check(
    players.slice(0, initial).every((p) => p.frames.patch > expected * 0.9),
    `every client got > 90% of ${expected} frames as patches over the fast path`,
  )
  check(
    players.every((p) => p.handled > 0 && p.handled === p.moves && world!.state.players[p.name]!.x === p.moves),
    'every move sent was handled on the server, once each',
  )
  check(
    players.every((p) => p.offFast === 0 && p.world!.stats().fastFallbacks === 0),
    'no steady client ever left the fast path',
  )
  say('server stats', JSON.stringify(world!.stats), `framesDropped=${fast.framesDropped}`)
  check(world!.stats!.fastSeats === players.length, `the server counts ${players.length} fast seats`)
  check(await until(() => fast.seats === players.length, 5_000), `the provider holds ${players.length} seats (${fast.seats})`)

  const leaver = players[0]!
  const before = fast.seats
  leaver.client.close()
  check(await until(() => fast.seats === before - 1, 5_000), `${leaver.name} dropped: its fast path was released (${before} -> ${fast.seats})`)
  if (players.length > 1) {
    await sleep(1_000)
    check(players.slice(1).every((p) => p.world!.stats().fastPath), 'the others stayed on the fast path')
  }
} catch (error) {
  say('ERROR', error)
  failures.push(String(error))
} finally {
  for (const p of [...players, ...churners]) {
    p.mp?.close()
    p.client.close()
  }
  await srv.close()
  await fast.close()
  await until(() => open.peers.size === 0 && open.channels.size === 0, 5_000)
  check(open.peers.size === 0, `every peer connection closed (${open.peers.size} open)`)
  check(open.channels.size === 0, `every data channel reported its close (${[...open.channels].map((c) => `${c.label}#${c.id}:${c.readyState}`).join(', ') || 'none open'})`)
  say(`closed; ${failures.length ? `${failures.length} FAILED: ${failures.join('; ')}` : 'all checks passed'}`)
  process.exitCode = failures.length ? 1 : 0
}

let stuck = false
setTimeout(() => {
  stuck = true
  console.log(`[${at()}] FAIL still open 15 s after closing:`, process.getActiveResourcesInfo())
  process.exit(1)
}, 15_000).unref()
process.on('exit', () => {
  if (!stuck) console.log(`[${at()}] exited on its own: nothing was left open`)
})
