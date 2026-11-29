import { writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { createSuperLineClient } from '@super-line/client'
import { SuperLineError } from '@super-line/core'
import type { ClientTransport } from '@super-line/core'
import { authClient } from '@super-line/plugin-auth/client'
import type { TokenStorage } from '@super-line/plugin-auth/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import type { World, WorldServerStats } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { contract } from '../src/contract.js'
import { delayedTransport } from '../src/netsim.js'
import { arena } from '../src/world.js'

const { values: flags } = parseArgs({
  options: {
    players: { type: 'string', default: '10' },
    duration: { type: 'string', default: '20' },
    world: { type: 'string' },
    url: { type: 'string', default: 'ws://localhost:8787' },
    delay: { type: 'string', default: '0' },
    jitter: { type: 'string', default: '0' },
    ramp: { type: 'string', default: '5' },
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
const loadAtStart = loadavg()[0]
const params = {
  players: num('players', flags.players, 1),
  durationS: num('duration', flags.duration, 1),
  world: flags.world ?? `bench-${Date.now()}`,
  url: flags.url,
  delayMs: num('delay', flags.delay, 0),
  jitterMs: num('jitter', flags.jitter, 0),
  rampPerS: num('ramp', flags.ramp, 0.1),
}
const SETTLE_MS = 2000

type ArenaWorld = World<typeof arena>

interface Bot {
  index: number
  name: string
  joined: boolean
  joinMs?: number
  failure?: { stage: 'signUp' | 'join'; code: string; message: string }
  closed?: string
  close(): void
  world?: ArenaWorld
  rtts: number[]
  frames: number
  frameBytes: number[]
  sendErrors: Map<string, number>
  window?: { frames0: number; t0: number; t1?: number; frames1?: number; sent0: number; applied0: number; rejected0: number; superseded0: number }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const codeOf = (err: unknown) => (err instanceof SuperLineError ? err.code : err instanceof Error ? err.name : 'UNKNOWN')
const quantile = (xs: number[], q: number): number | undefined => {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}
const mean = (xs: number[]): number | undefined => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined)

const memory = (): TokenStorage => {
  let t: string | null = null
  return { get: () => t, set: (v) => void (t = v) }
}

const socketUrl = `${params.url}/ws?world=${encodeURIComponent(params.world)}`
const transport = (): ClientTransport => {
  const ws = webSocketClientTransport({ url: socketUrl })
  if (params.delayMs === 0 && params.jitterMs === 0) return ws
  const setting = { delayMs: params.delayMs, jitterMs: params.jitterMs }
  return delayedTransport(ws, { setting: () => setting })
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
  const bot: Bot = {
    index,
    name,
    joined: false,
    close: () => auth.client.close(),
    rtts: [],
    frames: 0,
    frameBytes: [],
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
    const world = await multiplayerClient(auth.client, { world: arena }, { clockEveryMs: 1000 }).join(params.world)
    bot.world = world
    bot.joined = true
    bot.joinMs = performance.now() - t0
    world.on('frame', () => void bot.frames++)
    world.on('closed', ({ reason }) => (bot.closed = reason))
    void drive(bot, world)
  } catch (err) {
    bot.failure = { stage: 'join', code: codeOf(err), message: (err as Error).message }
  }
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
        if (r.applied) bot.rtts.push(performance.now() - sentAt)
      })
      .catch((err: unknown) => {
        const code = codeOf(err)
        bot.sendErrors.set(code, (bot.sendErrors.get(code) ?? 0) + 1)
      })
    await sleep(300 + Math.random() * 1200)
  }
}

const log = (s: string) => process.stderr.write(`${s}\n`)
log(`bench: ${params.players} bots → ${socketUrl}, ramp ${params.rampPerS}/s, then ${params.durationS}s measured`)

const bots: Bot[] = []
const starting: Promise<void>[] = []
const rampStart = performance.now()
for (let i = 0; i < params.players; i++) {
  starting.push(startBot(i).then((b) => void (bots[i] = b)))
  await sleep(1000 / params.rampPerS)
}
await Promise.all(starting)
const rampS = (performance.now() - rampStart) / 1000
const live = () => bots.filter((b) => b.world && !b.world.closed)
log(`bench: ${live().length}/${params.players} joined in ${rampS.toFixed(1)}s; settling ${SETTLE_MS}ms`)
await sleep(SETTLE_MS)

for (const b of live()) {
  const s = b.world!.stats()
  b.rtts.length = 0
  b.frameBytes.length = 0
  b.window = {
    frames0: b.frames,
    t0: performance.now(),
    sent0: s.commandsSent,
    applied0: s.commandsApplied,
    rejected0: s.commandsRejected,
    superseded0: s.commandsSuperseded,
  }
}

const loop = monitorEventLoopDelay({ resolution: 10 })
loop.enable()
const cpu0 = process.cpuUsage()
const wall0 = performance.now()
const samples: (WorldServerStats & { at: number })[] = []
const sampleServer = () => {
  for (const b of live()) b.frameBytes.push(b.world!.stats().frameBytes)
  const source = live().find((b) => b.world!.stats().server)
  const s = source?.world!.stats().server
  if (s && samples.at(-1)?.framesSent !== s.framesSent) samples.push({ ...s, at: performance.now() })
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
for (const b of bots) if (b.window) Object.assign(b.window, { t1: performance.now(), frames1: b.frames })
running = false

const tickRate = live()[0]?.world?.tickRate ?? 0
const budgetMs = tickRate > 0 ? 1000 / tickRate : undefined

const botRows = bots.map((b) => {
  const s = b.world?.stats()
  const w = b.window
  const seconds = w?.t1 !== undefined ? (w.t1 - w.t0) / 1000 : undefined
  return {
    bot: b.name,
    joined: b.joined,
    joinMs: b.joinMs,
    failure: b.failure,
    closed: b.closed,
    rttMedianMs: quantile(b.rtts, 0.5),
    rttP95Ms: quantile(b.rtts, 0.95),
    rttSamples: b.rtts.length,
    clockRttMs: s?.rttMs,
    framesPerSecond: seconds && w ? (w.frames1! - w.frames0) / seconds : undefined,
    frameBytesMean: mean(b.frameBytes),
    commandsSent: s && w ? s.commandsSent - w.sent0 : undefined,
    commandsApplied: s && w ? s.commandsApplied - w.applied0 : undefined,
    commandsRejected: s && w ? s.commandsRejected - w.rejected0 : undefined,
    commandsSuperseded: s && w ? s.commandsSuperseded - w.superseded0 : undefined,
    pendingAtEnd: s?.pendingCommands,
    sendErrors: Object.fromEntries(b.sendErrors),
  }
})

const window = samples.slice(1)
const server = samples.length
  ? {
      samples: samples.length,
      tickRateConfigured: tickRate,
      tickBudgetMs: budgetMs,
      tickMsMean: mean(window.map((s) => s.tickMsMean)),
      tickMsMax: Math.max(...samples.map((s) => s.tickMsMax)),
      ticksPerSecondMean: mean(window.map((s) => s.ticksPerSecond)),
      ticksPerSecondMin: Math.min(...window.map((s) => s.ticksPerSecond)),
      ticksDroppedDuringRun: samples.at(-1)!.ticksDropped - samples[0]!.ticksDropped,
      ticksDroppedTotal: samples.at(-1)!.ticksDropped,
      frameBytes: samples.at(-1)!.frameBytes,
      seated: samples.at(-1)!.seated,
      away: samples.at(-1)!.away,
      saveMsLast: samples.at(-1)!.saveMs,
    }
  : undefined

const joinFailures: Record<string, number> = {}
for (const b of bots) if (b.failure) joinFailures[`${b.failure.stage}:${b.failure.code}`] = (joinFailures[`${b.failure.stage}:${b.failure.code}`] ?? 0) + 1

const allRtts = bots.flatMap((b) => b.rtts)
const okRows = botRows.filter((r) => r.joined)
const summary = {
  joined: okRows.length,
  joinFailures,
  closedDuringRun: botRows.filter((r) => r.closed).map((r) => `${r.bot}:${r.closed}`),
  rttMedianMs: quantile(allRtts, 0.5),
  rttP95Ms: quantile(allRtts, 0.95),
  framesPerSecondMin: Math.min(...okRows.map((r) => r.framesPerSecond ?? 0)),
  framesPerSecondMean: mean(okRows.map((r) => r.framesPerSecond ?? 0)),
  frameBytesMean: mean(okRows.flatMap((r) => (r.frameBytesMean === undefined ? [] : [r.frameBytesMean]))),
  commandsSent: okRows.reduce((a, r) => a + (r.commandsSent ?? 0), 0),
  commandsApplied: okRows.reduce((a, r) => a + (r.commandsApplied ?? 0), 0),
  commandsRejected: okRows.reduce((a, r) => a + (r.commandsRejected ?? 0), 0),
  commandsSuperseded: okRows.reduce((a, r) => a + (r.commandsSuperseded ?? 0), 0),
  pendingAtEnd: okRows.reduce((a, r) => a + (r.pendingAtEnd ?? 0), 0),
}

const f = (v: number | undefined, d = 1) => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(d))
const failures: string[] = []
if (Object.keys(joinFailures).length)
  failures.push(
    `${params.players - okRows.length} bot(s) did not join: ${Object.entries(joinFailures).map(([k, n]) => `${k} ×${n}`).join(', ')} (first: ${bots.find((b) => b.failure)?.failure?.message})`,
  )
if (summary.closedDuringRun.length) failures.push(`world closed for ${summary.closedDuringRun.join(', ')}`)
if (!server) failures.push('no server numbers: is the worker running with multiplayer({ stats: true })?')
if (server && server.samples < 3)
  failures.push(`only ${server.samples} fresh server reading(s) in ${params.durationS}s: clock replies are not coming back about once a second`)
if (server && server.ticksPerSecondMean !== undefined && server.ticksPerSecondMean < tickRate * 0.9)
  failures.push(`server ran ${server.ticksPerSecondMean.toFixed(1)} ticks/s against ${tickRate} configured`)
if (server && server.ticksDroppedDuringRun > 0) failures.push(`server dropped ${server.ticksDroppedDuringRun} catch-up ticks`)
const sendRate = live()[0]?.world?.sendRate ?? 0
const starved = okRows.filter((r) => (r.framesPerSecond ?? 0) < sendRate * 0.9)
if (starved.length)
  failures.push(`${starved.length} bot(s) received under 90% of ${sendRate} frames/s (lowest ${f(Math.min(...starved.map((r) => r.framesPerSecond ?? 0)))})`)
if (runner.eventLoopDelayP99Ms > 100 || runner.cpuPercent > 85)
  failures.push(
    `the runner itself is saturated (${f(runner.cpuPercent, 0)}% of a core, event loop p99 ${f(runner.eventLoopDelayP99Ms)}ms), so frames and replies queue on this side: split the bots across processes on one --world`,
  )
const warnings: string[] = []
const load = Math.max(loadAtStart ?? 0, loadavg()[0]!)
if (load > cpus().length * 4)
  warnings.push(`machine load average ${f(load)} on ${cpus().length} cpus: the world, the Worker and this runner are all short of CPU`)

const report = {
  startedAt,
  node: process.version,
  machine: { cpus: cpus().length, loadAverage1mAtStart: loadAtStart, loadAverage1mAtEnd: loadavg()[0] },
  params,
  rampS,
  measuredS: params.durationS,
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

console.log(
  `\ngame-arena bench  ${startedAt}  node ${process.version}  ${report.machine.cpus} cpus, load ${f(loadAtStart)} → ${f(report.machine.loadAverage1mAtEnd)}`,
)
console.log(
  `players ${params.players} · world ${params.world} · ${params.url} · delay ${params.delayMs}ms jitter ${params.jitterMs}ms · ramp ${params.rampPerS}/s (${rampS.toFixed(1)}s) · measured ${params.durationS}s\n`,
)
console.log(
  table(
    ['bot', 'rtt p50', 'rtt p95', 'fps', 'bytes', 'sent', 'applied', 'rejected', 'superseded', 'pending', 'note'],
    botRows.map((r) => [
      r.bot,
      f(r.rttMedianMs),
      f(r.rttP95Ms),
      f(r.framesPerSecond),
      f(r.frameBytesMean, 0),
      String(r.commandsSent ?? '-'),
      String(r.commandsApplied ?? '-'),
      String(r.commandsRejected ?? '-'),
      String(r.commandsSuperseded ?? '-'),
      String(r.pendingAtEnd ?? '-'),
      r.failure ? `${r.failure.stage} ${r.failure.code}` : (r.closed ?? ''),
    ]),
  ),
)
console.log(
  `\nall bots: joined ${summary.joined}/${params.players} · rtt p50 ${f(summary.rttMedianMs)}ms p95 ${f(summary.rttP95Ms)}ms · fps mean ${f(summary.framesPerSecondMean)} min ${f(summary.framesPerSecondMin)} · frame ${f(summary.frameBytesMean, 0)} B · commands ${summary.commandsSent} sent / ${summary.commandsApplied} applied / ${summary.commandsRejected} rejected / ${summary.commandsSuperseded} superseded · ${summary.pendingAtEnd} pending`,
)
if (server)
  console.log(
    `server: tick mean ${f(server.tickMsMean, 2)}ms max ${f(server.tickMsMax, 2)}ms (budget ${f(server.tickBudgetMs, 1)}ms) · ${f(server.ticksPerSecondMean)} ticks/s mean, ${f(server.ticksPerSecondMin)} min (configured ${tickRate}) · dropped ${server.ticksDroppedDuringRun} · seated ${server.seated} away ${server.away} · ${server.samples} samples`,
  )
console.log(
  `runner (this process): ${f(runner.cpuPercent, 0)}% of one core · event loop delay p50 ${f(runner.eventLoopDelayP50Ms)}ms p99 ${f(runner.eventLoopDelayP99Ms)}ms max ${f(runner.eventLoopDelayMaxMs)}ms`,
)
for (const w of warnings) console.log(`\nwarning: ${w}`)
console.log(failures.length ? `\nFAIL\n${failures.map((x) => `  - ${x}`).join('\n')}` : '\nOK')

if (flags.json) writeFileSync(flags.json, `${JSON.stringify(report, null, 2)}\n`)
await Promise.race([Promise.allSettled(live().map((b) => b.world!.leave())), sleep(3000)])
for (const b of bots) b.close()
process.exit(failures.length ? 1 : 0)
