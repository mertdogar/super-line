import { writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { RTCPeerConnection } from 'node-datachannel/polyfill'
import { createSuperLineClient } from '@super-line/client'
import { SuperLineError } from '@super-line/core'
import type { ClientTransport } from '@super-line/core'
import { cloudflareFastPathClient } from '@super-line/multiplayer-cloudflare/client'
import { authClient } from '@super-line/plugin-auth/client'
import type { TokenStorage } from '@super-line/plugin-auth/client'
import type { FastPathClient } from '@super-line/plugin-multiplayer'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import type { World, WorldServerStats, WorldStats } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { arenaContract, contract } from '../src/contract.js'
import { delayedTransport } from '../src/netsim.js'
import type { arena } from '../src/world.js'

const { values: flags } = parseArgs({
  options: {
    players: { type: 'string', default: '10' },
    duration: { type: 'string', default: '20' },
    world: { type: 'string' },
    url: { type: 'string', default: 'ws://localhost:8080' },
    'no-fast': { type: 'boolean', default: false },
    delay: { type: 'string', default: '0' },
    jitter: { type: 'string', default: '0' },
    json: { type: 'string' },
    timestamp: { type: 'string' },
  },
})

const num = (name: string, v: string, min: number): number => {
  const n = Number(v)
  if (!Number.isFinite(n) || n < min) throw new Error(`--${name} must be a number >= ${min}, got "${v}"`)
  return n
}
const startedAt = flags.timestamp ?? new Date().toISOString()
const loadAtStart = loadavg()
const params = {
  players: num('players', flags.players, 1),
  durationS: num('duration', flags.duration, 1),
  world: flags.world ?? `bench-${Date.now()}`,
  url: flags.url,
  fast: !flags['no-fast'],
  delayMs: num('delay', flags.delay, 0),
  jitterMs: num('jitter', flags.jitter, 0),
}
/** Bots joining at once. Sessions from one public address lose their first connectivity checks beyond two. */
const AT_ONCE = 2
const FAST_UP_MS = 20_000
const SETTLE_MS = 2000

type ArenaWorld = World<typeof arena>
type Route = 'fast' | 'ws'

interface PerRoute {
  frames: number
  bytes: number[]
  /** Estimated one-way delay per frame, ms: from the server building it to this bot taking it in. */
  latency: number[]
}

interface Bot {
  index: number
  name: string
  joined: boolean
  joinMs?: number
  fastUpMs?: number
  failure?: { stage: 'signUp' | 'join' | 'fastPath'; code: string; message: string }
  closed?: string
  close(): void
  world?: ArenaWorld
  /** True while the fast-path tap hands a frame to the plugin, which emits `frame` synchronously. */
  inFast: boolean
  lastFastBytes: number
  measuring: boolean
  route: Record<Route, PerRoute>
  appliedMs: number[]
  handledMs: number[]
  sendErrors: Map<string, number>
  start?: WorldStats
  t0?: number
  t1?: number
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const codeOf = (err: unknown) => (err instanceof SuperLineError ? err.code : err instanceof Error ? err.name : 'UNKNOWN')
const quantile = (xs: number[], q: number): number | undefined => {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}
const mean = (xs: number[]): number | undefined => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined)
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

const memory = (): TokenStorage => {
  let t: string | null = null
  return { get: () => t, set: (v) => void (t = v) }
}

const socketUrl = `${params.url}/ws`
const transport = (): ClientTransport => {
  const ws = webSocketClientTransport({ url: socketUrl })
  if (params.delayMs === 0 && params.jitterMs === 0) return ws
  const setting = { delayMs: params.delayMs, jitterMs: params.jitterMs }
  return delayedTransport(ws, { setting: () => setting })
}

/** The client half through node-datachannel, with a tap that marks what arrives on the fast path. */
const tapped = (bot: Bot): FastPathClient => {
  const inner = cloudflareFastPathClient({ rtc: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection })
  return {
    open: (signal, on) =>
      inner.open(signal, {
        ...on,
        message(data) {
          bot.inFast = true
          bot.lastFastBytes = data.byteLength
          try {
            on.message(data)
          } finally {
            bot.inFast = false
          }
        },
      }),
  }
}

let running = true

async function startBot(index: number): Promise<Bot> {
  const name = `bot-${index}`
  const auth = authClient({
    authedRole: 'user',
    storage: memory(),
    connect: ({ role, params: p }) =>
      createSuperLineClient(contract, { transport: transport(), role: role as 'user', params: p }),
  })
  let mp: { close(): void } | undefined
  const bot: Bot = {
    index,
    name,
    joined: false,
    close: () => {
      mp?.close()
      auth.client.close()
    },
    inFast: false,
    lastFastBytes: 0,
    measuring: false,
    route: { fast: { frames: 0, bytes: [], latency: [] }, ws: { frames: 0, bytes: [], latency: [] } },
    appliedMs: [],
    handledMs: [],
    sendErrors: new Map(),
  }
  const t0 = performance.now()
  try {
    await auth.ready
    await auth.signUp({ email: `${name}-${process.pid}@${params.world}.bench`, password: 'bench-password', displayName: name })
  } catch (err) {
    bot.failure = { stage: 'signUp', code: codeOf(err), message: (err as Error).message }
    return bot
  }
  try {
    const m = multiplayerClient(auth.client, arenaContract, {
      clockEveryMs: 1000,
      ...(params.fast ? { fastPath: tapped(bot) } : {}),
    })
    mp = m
    const world = await m.join(params.world)
    bot.world = world
    bot.joined = true
    bot.joinMs = performance.now() - t0
    world.on('frame', (f) => {
      if (!bot.measuring) return
      const r = bot.route[bot.inFast ? 'fast' : 'ws']
      r.frames++
      r.bytes.push(bot.inFast ? bot.lastFastBytes : world.stats().frameBytes)
      const now = world.serverTick()
      if (now !== undefined && f.ms !== undefined)
        r.latency.push((now - f.tick - (f.ms * world.tickRate) / 1000) * (1000 / world.tickRate))
    })
    world.on('closed', ({ reason }) => (bot.closed = reason))
  } catch (err) {
    bot.failure = { stage: 'join', code: codeOf(err), message: (err as Error).message }
    return bot
  }
  if (params.fast) {
    const until = performance.now() + FAST_UP_MS
    while (!bot.world!.stats().fastPath && performance.now() < until) await sleep(50)
    if (bot.world!.stats().fastPath) bot.fastUpMs = performance.now() - t0
    else bot.failure = { stage: 'fastPath', code: 'NOT_UP', message: `no frame on the fast path ${FAST_UP_MS / 1000} s after joining` }
  }
  void drive(bot, bot.world!)
  return bot
}

async function drive(bot: Bot, world: ArenaWorld): Promise<void> {
  while (running && !world.closed) {
    const a = Math.random() * Math.PI * 2
    const still = Math.random() < 0.15
    const sentAt = performance.now()
    world
      .send(still ? { x: 0, y: 0 } : { x: Math.cos(a), y: Math.sin(a) })
      .then((r) => {
        if (!bot.measuring) return
        if (r.applied) bot.appliedMs.push(performance.now() - sentAt)
        else if (r.handled) bot.handledMs.push(performance.now() - sentAt)
      })
      .catch((err: unknown) => {
        const code = codeOf(err)
        bot.sendErrors.set(code, (bot.sendErrors.get(code) ?? 0) + 1)
      })
    await sleep(300 + Math.random() * 1200)
  }
}

const log = (s: string) => process.stderr.write(`${s}\n`)
log(
  `bench: ${params.players} bots → ${socketUrl}, ${params.fast ? 'fast path' : 'WebSocket only (--no-fast)'}, ${AT_ONCE} joining at a time, then ${params.durationS}s measured`,
)

const bots: Bot[] = []
const rampStart = performance.now()
let next = 0
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let i = next++; i < params.players; i = next++) {
      bots[i] = await startBot(i)
      const b = bots[i]!
      log(
        `  ${b.name}: ${b.failure ? `${b.failure.stage} ${b.failure.code}` : `joined ${b.joinMs!.toFixed(0)}ms${b.fastUpMs !== undefined ? `, fast path up ${b.fastUpMs.toFixed(0)}ms` : ''}`}`,
      )
    }
  }),
)
const rampS = (performance.now() - rampStart) / 1000
const live = () => bots.filter((b) => b.world && !b.world.closed)
log(`bench: ${live().length}/${params.players} joined in ${rampS.toFixed(1)}s; settling ${SETTLE_MS}ms`)
await sleep(SETTLE_MS)

for (const b of live()) {
  b.start = b.world!.stats()
  b.t0 = performance.now()
  b.measuring = true
}

const loop = monitorEventLoopDelay({ resolution: 10 })
loop.enable()
const cpu0 = process.cpuUsage()
const wall0 = performance.now()
const samples: (WorldServerStats & { at: number })[] = []
let lastReading: WorldServerStats | undefined
const sampleServer = () => {
  const s = live()[0]?.world!.stats().server
  if (s && s !== lastReading) samples.push({ ...s, at: performance.now() })
  lastReading = s
}
const sampler = setInterval(sampleServer, 1000)
await sleep(params.durationS * 1000)
loop.disable()
const cpu1 = process.cpuUsage(cpu0)
const runner = {
  cpuPercent: ((cpu1.user + cpu1.system) / 1000 / (performance.now() - wall0)) * 100,
  eventLoopDelayP50Ms: loop.percentile(50) / 1e6,
  eventLoopDelayP99Ms: loop.percentile(99) / 1e6,
  eventLoopDelayMaxMs: loop.max / 1e6,
}
clearInterval(sampler)
sampleServer()
for (const b of bots) {
  if (b.measuring) b.t1 = performance.now()
  b.measuring = false
}
running = false

const tickRate = live()[0]?.world?.tickRate ?? 0
const sendRate = live()[0]?.world?.sendRate ?? 0
const delta = (b: Bot, k: keyof WorldStats): number | undefined => {
  const s = b.world?.stats()
  return s && b.start ? (s[k] as number) - (b.start[k] as number) : undefined
}

const routeSummary = (r: PerRoute[], seconds: number) => ({
  frames: sum(r.map((x) => x.frames)),
  framesPerSecondPerBot: r.length && seconds ? sum(r.map((x) => x.frames)) / r.length / seconds : undefined,
  bytesMean: mean(r.flatMap((x) => x.bytes)),
  latencyP50Ms: quantile(r.flatMap((x) => x.latency), 0.5),
  latencyP95Ms: quantile(r.flatMap((x) => x.latency), 0.95),
  latencyP99Ms: quantile(r.flatMap((x) => x.latency), 0.99),
})

const botRows = bots.map((b) => {
  const s = b.world?.stats()
  const seconds = b.t0 !== undefined && b.t1 !== undefined ? (b.t1 - b.t0) / 1000 : 0
  const fast = routeSummary([b.route.fast], seconds)
  const ws = routeSummary([b.route.ws], seconds)
  return {
    bot: b.name,
    joined: b.joined,
    joinMs: b.joinMs,
    fastUpMs: b.fastUpMs,
    failure: b.failure,
    closed: b.closed,
    fastPathAtEnd: s?.fastPath,
    fast,
    ws,
    appliedP50Ms: quantile(b.appliedMs, 0.5),
    handledP50Ms: quantile(b.handledMs, 0.5),
    commandsSent: delta(b, 'commandsSent'),
    commandsApplied: delta(b, 'commandsApplied'),
    commandsHandled: delta(b, 'commandsHandled'),
    commandsRejected: delta(b, 'commandsRejected'),
    commandsSuperseded: delta(b, 'commandsSuperseded'),
    fastFramesLost: delta(b, 'fastFramesLost'),
    fastFallbacks: delta(b, 'fastFallbacks'),
    fastPacketsTrimmed: delta(b, 'fastPacketsTrimmed'),
    fastCommandsTooLarge: delta(b, 'fastCommandsTooLarge'),
    pendingAtEnd: s?.pendingCommands,
    clockErrorMs: s?.clockErrorMs,
    sendErrors: Object.fromEntries(b.sendErrors),
  }
})

const measured = bots.filter((b) => b.t0 !== undefined)
const seconds = params.durationS
const window = samples.slice(1)
const first = samples[0]
const last = samples.at(-1)
const server =
  first && last
    ? {
        samples: samples.length,
        tickRateConfigured: tickRate,
        tickBudgetMs: tickRate > 0 ? 1000 / tickRate : undefined,
        tickMsMean: mean(window.map((s) => s.tickMsMean)),
        tickMsMax: Math.max(...samples.map((s) => s.tickMsMax)),
        ticksPerSecondMean: mean(window.map((s) => s.ticksPerSecond)),
        ticksPerSecondMin: window.length ? Math.min(...window.map((s) => s.ticksPerSecond)) : undefined,
        ticksDroppedDuringRun: last.ticksDropped - first.ticksDropped,
        frameBytes: last.frameBytes,
        seated: last.seated,
        away: last.away,
        fastSeats: last.fastSeats,
        fastFrameBytes: last.fastFrameBytes,
        fastFramesSentDuringRun:
          last.fastFramesSent !== undefined ? last.fastFramesSent - (first.fastFramesSent ?? 0) : undefined,
        fastFramesTooLargeDuringRun:
          last.fastFramesTooLarge !== undefined ? last.fastFramesTooLarge - (first.fastFramesTooLarge ?? 0) : undefined,
        fastFallbacksDuringRun:
          last.fastFallbacks !== undefined ? last.fastFallbacks - (first.fastFallbacks ?? 0) : undefined,
      }
    : undefined

const joinFailures: Record<string, number> = {}
for (const b of bots) if (b.failure) joinFailures[`${b.failure.stage}:${b.failure.code}`] = (joinFailures[`${b.failure.stage}:${b.failure.code}`] ?? 0) + 1

const okRows = botRows.filter((r) => r.joined)
const total = (k: keyof (typeof botRows)[number]) => okRows.reduce((a, r) => a + ((r[k] as number | undefined) ?? 0), 0)
const summary = {
  joined: okRows.length,
  fastPathUp: okRows.filter((r) => r.fastUpMs !== undefined).length,
  fastUpMsMedian: quantile(okRows.flatMap((r) => (r.fastUpMs === undefined ? [] : [r.fastUpMs])), 0.5),
  joinFailures,
  closedDuringRun: botRows.filter((r) => r.closed).map((r) => `${r.bot}:${r.closed}`),
  fast: routeSummary(measured.map((b) => b.route.fast), seconds),
  ws: routeSummary(measured.map((b) => b.route.ws), seconds),
  framesPerSecondMin: Math.min(
    ...measured.map((b) => (b.route.fast.frames + b.route.ws.frames) / ((b.t1! - b.t0!) / 1000)),
  ),
  appliedP50Ms: quantile(measured.flatMap((b) => b.appliedMs), 0.5),
  appliedP95Ms: quantile(measured.flatMap((b) => b.appliedMs), 0.95),
  handledP50Ms: quantile(measured.flatMap((b) => b.handledMs), 0.5),
  handledP95Ms: quantile(measured.flatMap((b) => b.handledMs), 0.95),
  commandsSent: total('commandsSent'),
  commandsApplied: total('commandsApplied'),
  commandsHandled: total('commandsHandled'),
  commandsRejected: total('commandsRejected'),
  commandsSuperseded: total('commandsSuperseded'),
  fastFramesLost: total('fastFramesLost'),
  fastFallbacks: total('fastFallbacks'),
  fastPacketsTrimmed: total('fastPacketsTrimmed'),
  fastCommandsTooLarge: total('fastCommandsTooLarge'),
  pendingAtEnd: total('pendingAtEnd'),
}

const f = (v: number | undefined, d = 1) => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(d))
const failures: string[] = []
if (Object.keys(joinFailures).length)
  failures.push(
    `${Object.values(joinFailures).reduce((a, b) => a + b, 0)} bot(s) failed: ${Object.entries(joinFailures).map(([k, n]) => `${k} ×${n}`).join(', ')} (first: ${bots.find((b) => b.failure)?.failure?.message})`,
  )
if (summary.closedDuringRun.length) failures.push(`world closed for ${summary.closedDuringRun.join(', ')}`)
if (!server) failures.push('no server numbers: is the server running with multiplayer({ stats: true })?')
if (server && server.samples < 3)
  failures.push(`only ${server.samples} fresh server reading(s) in ${seconds}s: clock replies are not coming back about once a second`)
if (params.fast && server && server.fastSeats === undefined)
  failures.push('the server has no fast path: start it with REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN set')
if (server?.ticksPerSecondMean !== undefined && server.ticksPerSecondMean < tickRate * 0.9)
  failures.push(`server ran ${server.ticksPerSecondMean.toFixed(1)} ticks/s against ${tickRate} configured`)
if (server && server.ticksDroppedDuringRun > 0) failures.push(`server dropped ${server.ticksDroppedDuringRun} catch-up ticks`)
if (measured.length && summary.framesPerSecondMin < sendRate * 0.9)
  failures.push(`a bot received ${f(summary.framesPerSecondMin)} frames/s, under 90% of ${sendRate}`)
if (params.fast && summary.fastFallbacks > 0)
  failures.push(`${summary.fastFallbacks} fallback(s) from the fast path to the WebSocket during the measured window`)
if (params.fast && summary.ws.frames > 0)
  failures.push(`${summary.ws.frames} frame(s) came over the WebSocket during the measured window of a fast-path run`)
if (runner.eventLoopDelayP99Ms > 100 || runner.cpuPercent > 85)
  failures.push(
    `the runner itself is saturated (${f(runner.cpuPercent, 0)}% of a core, event loop p99 ${f(runner.eventLoopDelayP99Ms)}ms), so frames and replies queue on this side`,
  )
const warnings: string[] = []
const load = Math.max(loadAtStart[0] ?? 0, loadavg()[0]!)
if (load > cpus().length) warnings.push(`machine load average ${f(load)} on ${cpus().length} cpus: the server and this runner are short of CPU`)
if (server?.fastFramesTooLargeDuringRun)
  warnings.push(`${server.fastFramesTooLargeDuringRun} frame(s) were too large for a seat's link and went over the WebSocket`)
if (params.delayMs || params.jitterMs)
  warnings.push(
    `--delay/--jitter delay only the super-line WebSocket (joins, signaling, clock, its frames and commands); the fast path's WebRTC traffic is NOT delayed`,
  )

const report = {
  startedAt,
  node: process.version,
  machine: { cpus: cpus().length, loadAverageAtStart: loadAtStart, loadAverageAtEnd: loadavg() },
  params,
  rampS,
  measuredS: seconds,
  runner,
  summary,
  server,
  bots: botRows,
  failures,
  warnings,
  ok: failures.length === 0,
}

const table = (head: string[], rows: string[][]) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join('  ')
  return [line(head), w.map((n) => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n')
}
const loads = (l: number[]) => l.map((x) => x.toFixed(2)).join(' ')

console.log(
  `\ngame-arena-fast bench  ${startedAt}  node ${process.version}  ${cpus().length} cpus, load (1/5/15 min) ${loads(loadAtStart)} → ${loads(loadavg())}`,
)
console.log(
  `players ${params.players} · ${params.fast ? 'FAST PATH' : 'WEBSOCKET ONLY'} · world ${params.world} · ${params.url} · delay ${params.delayMs}ms jitter ${params.jitterMs}ms (WebSocket only) · ramp ${rampS.toFixed(1)}s · measured ${seconds}s\n`,
)
console.log(
  table(
    ['bot', 'route', 'fps fast', 'fps ws', 'B fast', 'B ws', 'lat p50', 'lat p95', 'applied', 'handled', 'lost', 'fallback', 'note'],
    botRows.map((r) => {
      const main = r.fast.frames >= r.ws.frames ? r.fast : r.ws
      return [
        r.bot,
        r.fastPathAtEnd ? 'fast' : 'ws',
        f(r.fast.framesPerSecondPerBot),
        f(r.ws.framesPerSecondPerBot),
        f(r.fast.bytesMean, 0),
        f(r.ws.bytesMean, 0),
        f(main.latencyP50Ms),
        f(main.latencyP95Ms),
        String(r.commandsApplied ?? '-'),
        String(r.commandsHandled ?? '-'),
        String(r.fastFramesLost ?? '-'),
        String(r.fastFallbacks ?? '-'),
        r.failure ? `${r.failure.stage} ${r.failure.code}` : (r.closed ?? ''),
      ]
    }),
  ),
)
const routeLine = (name: string, r: ReturnType<typeof routeSummary>) =>
  `  ${name.padEnd(9)} ${String(r.frames).padStart(6)} frames · ${f(r.framesPerSecondPerBot)}/s per bot · ${f(r.bytesMean, 0)} B mean · latency p50 ${f(r.latencyP50Ms)}ms p95 ${f(r.latencyP95Ms)}ms p99 ${f(r.latencyP99Ms)}ms`
console.log(`\nframes by route (latency = server clock estimate at arrival minus when the server built the frame):`)
console.log(routeLine('fast path', summary.fast))
console.log(routeLine('WebSocket', summary.ws))
console.log(
  `commands: ${summary.commandsSent} sent · ${summary.commandsApplied} applied on the WebSocket (reply p50 ${f(summary.appliedP50Ms)}ms p95 ${f(summary.appliedP95Ms)}ms) · ${summary.commandsHandled} handled on the fast path (frame ack p50 ${f(summary.handledP50Ms)}ms p95 ${f(summary.handledP95Ms)}ms) · ${summary.commandsRejected} rejected · ${summary.commandsSuperseded} superseded · ${summary.pendingAtEnd} pending`,
)
console.log(
  `fast path: up for ${summary.fastPathUp}/${summary.joined} (median ${f(summary.fastUpMsMedian, 0)}ms after join start) · ${summary.fastFramesLost} frames lost · ${summary.fastFallbacks} fallbacks · ${summary.fastPacketsTrimmed} packets trimmed · ${summary.fastCommandsTooLarge} commands too large`,
)
if (server)
  console.log(
    `server: tick mean ${f(server.tickMsMean, 2)}ms max ${f(server.tickMsMax, 2)}ms (budget ${f(server.tickBudgetMs)}ms) · ${f(server.ticksPerSecondMean)} ticks/s mean (configured ${tickRate}) · dropped ${server.ticksDroppedDuringRun} · seated ${server.seated} away ${server.away}` +
      (server.fastSeats !== undefined
        ? ` · fast seats ${server.fastSeats}, ${server.fastFramesSentDuringRun} fast frames sent, ${f(server.fastFrameBytes, 0)} B mean, ${server.fastFramesTooLargeDuringRun} too large, ${server.fastFallbacksDuringRun} fallbacks`
        : ' · no fast path on the server') +
      ` · ${server.samples} samples`,
  )
console.log(
  `runner (this process): ${f(runner.cpuPercent, 0)}% of one core · event loop delay p50 ${f(runner.eventLoopDelayP50Ms)}ms p99 ${f(runner.eventLoopDelayP99Ms)}ms max ${f(runner.eventLoopDelayMaxMs)}ms`,
)
for (const w of warnings) console.log(`\nwarning: ${w}`)
console.log(failures.length ? `\nFAIL\n${failures.map((x) => `  - ${x}`).join('\n')}` : '\nOK')

if (flags.json) writeFileSync(flags.json, `${JSON.stringify(report, null, 2)}\n`)
await Promise.race([Promise.allSettled(live().map((b) => b.world!.leave())), sleep(3000)])
for (const b of bots) b.close()
await sleep(500)
process.exit(failures.length ? 1 : 0)
