import { execSync } from 'node:child_process'
import type { PlayerContext, TickContext } from '@super-line/plugin-multiplayer'
import { encodeFrame } from '../../../packages/plugin-multiplayer/src/fast.js'
import { diff } from '../../../packages/plugin-multiplayer/src/patch.js'
import { decodeBody } from '../src/body.js'
import { clamp, rotate } from '../src/kart.js'
import { LENGTH, centerline } from '../src/oval.js'
import { releaseSim } from '../src/sim.js'
import { admit, kartOf, kartWorld, raceState, worldId } from '../src/world.js'
import type { State } from '../src/world.js'

const SECONDS = 20
const TICK_RATE = kartWorld.tickRate!
const TICKS = SECONDS * TICK_RATE
const OLD = 3
const LOOKAHEAD = 8
const LANES = [-2, 2, 0, -2.5, 2.5, 0, -1.5, 1.5]
const STEER_GAIN = 2
/** Throttle on the curves, where full throttle slides into the outer wall. */
const CURVE_THROTTLE = 0.6

const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`)
const encoder = new TextEncoder()
const bytes = (v: unknown): number => encoder.encode(JSON.stringify(v)).byteLength

const samples = Array.from({ length: 2000 }, (_, i) => (i / 2000) * LENGTH)
const nearest = (x: number, z: number): number => {
  let best = 0
  let bestD = Infinity
  for (const u of samples) {
    const { at } = centerline(u)
    const d = (at[0] - x) ** 2 + (at[2] - z) ** 2
    if (d < bestD) [best, bestD] = [u, d]
  }
  return best
}

/** Follow the centre line, offset into the kart's lane, aiming LOOKAHEAD metres ahead. */
function steerKart(s: State, id: string, lane: number): void {
  const k = kartOf(s, id)!
  if (k.place) return
  const b = decodeBody(k.body)
  const u = nearest(b.position[0], b.position[2])
  const { at, dir } = centerline(u + LOOKAHEAD)
  const target = [at[0] + dir[2] * lane, at[2] - dir[0] * lane]
  const f = rotate(b.rotation, [0, 0, 1])
  const want = Math.atan2(target[0]! - b.position[0], target[1]! - b.position[2])
  let err = want - Math.atan2(f[0], f[2])
  while (err > Math.PI) err -= 2 * Math.PI
  while (err < -Math.PI) err += 2 * Math.PI
  const curving = Math.abs(dir[0]) > 0.05 && Math.abs(dir[2]) > 0.05
  k.input = { steer: clamp(-err * STEER_GAIN, -1, 1), throttle: curving ? CURVE_THROTTLE : 1, brake: 0 }
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const at = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length
  return { mean, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: s[s.length - 1]! }
}
const f = (x: number, d = 0) => x.toFixed(d)

const load = execSync('uptime').toString().trim()
const world = worldId('bench')
await admit(world)
const s = raceState(world)
const base = { tick: 0, now: 0, predicting: false, send() {}, broadcast() {} }
for (const id of ids) {
  const ctx: PlayerContext<never, { name: string }> = {
    ...base,
    players: Object.keys(s.seats),
    player: id,
    profile: { name: id.slice(-4) },
  }
  kartWorld.onJoin!(s, ctx)
}
const tickCtx: TickContext<never> = { ...base, players: ids, dt: 1 / TICK_RATE }
const propsAt = s.props.map((p) => decodeBody(p).position)

const tickMs: number[] = []
const wholeBytes: number[] = []
const prevPatch: number[] = []
const oldPatch: number[] = []
const fastFrame: number[] = []
const history: State[] = [structuredClone(s)]
/** What the server puts in a fast frame's acks: the receiving seat's own entry only. */
const acks = { [ids[0]!]: 1234 }
for (let t = 1; t <= TICKS; t++) {
  ids.forEach((id, i) => steerKart(s, id, LANES[i]!))
  const started = performance.now()
  kartWorld.onTick!(s, tickCtx)
  tickMs.push(performance.now() - started)
  const now = structuredClone(s)
  wholeBytes.push(bytes(now))
  const p1 = diff(history[history.length - 1], now) ?? {}
  prevPatch.push(bytes(p1))
  if (history.length >= OLD) {
    const p3 = diff(history[history.length - OLD], now) ?? {}
    oldPatch.push(bytes(p3))
    const head = { n: t, tick: t, ms: 3, epoch: 'abcdefghijklmnopqrstuv', acks }
    fastFrame.push(encodeFrame(head, JSON.stringify({ base: t - OLD, patch: p3 })).byteLength)
  }
  history.push(now)
  if (history.length > OLD + 1) history.shift()
}

const propsHit = s.props.filter((p, i) => {
  const at = decodeBody(p).position
  const from = propsAt[i]!
  return Math.hypot(at[0] - from[0], at[2] - from[2]) > 0.5
}).length
const laps = ids.map((id) => {
  const k = kartOf(s, id)!
  return `${k.lap}/${k.next}`
})

const t = stats(tickMs)
const w = stats(wholeBytes)
const line = (name: string, xs: number[]) => {
  const x = stats(xs)
  console.log(`  ${name.padEnd(34)} mean ${f(x.mean)}  p95 ${f(x.p95)}  max ${f(x.max)}`)
}
console.log(`game-kart frames bench: ${ids.length} karts, ${s.props.length} props, ${SECONDS} simulated s, ${TICKS} ticks`)
console.log(`load before the run: ${load}`)
console.log(`onTick cost, ms (Jolt ${2} steps + handling + write-back + race progress; no plugin, no network):`)
console.log(`  p50 ${f(t.p50, 3)}  p99 ${f(t.p99, 3)}  max ${f(t.max, 3)}  mean ${f(t.mean, 3)}`)
console.log(`whole-state JSON, bytes: mean ${f(w.mean)}  max ${f(w.max)}  last ${wholeBytes[wholeBytes.length - 1]}`)
console.log('per-tick patch (plugin diff), JSON bytes:')
line('against the previous tick', prevPatch)
line(`against a baseline ${OLD} ticks old`, oldPatch)
line(`fast frame around the ${OLD}-tick patch`, fastFrame)
console.log(`  of which the plugin's acks (the receiving seat's own entry): ${bytes({ acks }) - 2} bytes`)
console.log(`props moved > 0.5 m from their spawn: ${propsHit} of ${s.props.length}`)
console.log(`lap/next checkpoint per kart at the end: ${laps.join(' ')}`)
releaseSim(world)
process.exit(0)
