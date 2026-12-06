import type { WorldServerStats, WorldStats } from '@super-line/plugin-multiplayer/client'

/** 0 within budget, 1 over, 2 far over. */
export type Level = 0 | 1 | 2

/**
 * Where `value` sits against `budget`: within it (up to 10% past), over it (up to 2.2 times), or far over.
 * `higherIsBetter` flips the ratio, for rates that should reach their budget rather than stay under it.
 */
export function budgetLevel(value: number, budget: number, higherIsBetter = false): Level {
  const r = higherIsBetter ? budget / value : value / budget
  return r <= 1.1 ? 0 : r <= 2.2 ? 1 : 2
}

/** Fixed-size history of numbers, oldest first; a missing sample is NaN and plots nothing. */
export class Ring {
  readonly values: Float32Array
  size = 0
  private head = 0

  constructor(readonly capacity: number) {
    this.values = new Float32Array(capacity)
  }

  push(v: number | undefined): void {
    this.values[this.head] = v ?? NaN
    this.head = (this.head + 1) % this.capacity
    if (this.size < this.capacity) this.size++
  }

  /** `i` from 0 (oldest) to `size - 1` (newest). */
  at(i: number): number {
    return this.values[(this.head - this.size + i + this.capacity) % this.capacity]!
  }

  get last(): number {
    return this.size ? this.at(this.size - 1) : NaN
  }

  /** The largest sample, ignoring missing ones; 0 when there are none. */
  peak(): number {
    let m = 0
    for (let i = 0; i < this.size; i++) {
      const v = this.at(i)
      if (v > m) m = v
    }
    return m
  }

  mean(): number {
    let sum = 0
    let n = 0
    for (let i = 0; i < this.size; i++) {
      const v = this.at(i)
      if (v === v) {
        sum += v
        n++
      }
    }
    return n ? sum / n : NaN
  }

  clear(): void {
    this.size = this.head = 0
  }
}

/** The smallest of 1, 2, 2.5, 5 × 10ⁿ at or above `v`; 1 for nothing positive. */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  const n = v / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

/** A chart's top: room for its peak, and for its budget line with a quarter to spare. */
export function chartMax(peak: number, budget: number): number {
  return niceCeil(Math.max(peak, budget > 0 ? budget * 1.25 : 0))
}

/** Bar height in pixels: 0 for a missing sample, at least 1 for a measured one, at most `height`. */
export function barHeight(value: number, max: number, height: number): number {
  if (value !== value) return 0
  return Math.max(1, Math.min(height, (value / max) * height))
}

/** What the card reads from the engine each rendered frame; PlayCanvas's `app.stats` fits it. */
export interface FrameStats {
  readonly frameTime: number
  readonly fps: number
  readonly cpuUpdateTime: number
  readonly cpuRenderTime: number
  readonly drawCallCount: number
  readonly gpuFrameTime: number | undefined
}

/** The parts of a world handle the card reads. */
export interface ProfiledWorld {
  readonly tickRate: number
  readonly sendRate: number
  stats(): WorldStats
}

export interface Profiler {
  /** Call once per rendered frame. */
  frame(stats: FrameStats): void
  /** Bind the current world handle, or none; a new handle starts the network charts afresh. */
  setWorld(world: ProfiledWorld | undefined): void
}

const COLOURS = ['#5cc45c', '#e8c547', '#e5534b'] as const
const NEUTRAL = '#a9b4c0'
const CPU = '#6f8dff'
const STRIP = 'rgb(0 0 0 / 0.28)'
const LABEL = '#9a9a9a'
const VALUE = '#e6e6e6'
const BUDGET = 'rgb(255 255 255 / 0.45)'
const DASH = [3, 3]
const SOLID: number[] = []
const FONT = '10px system-ui, sans-serif'
const SAMPLE_MS = 250
const STORE_KEY = 'game-arena-fast.profiler.collapsed'

interface Chart {
  label: string
  ring: Ring
  budget: number
  higher: boolean
  format: (v: number) => string
  text: string
  dirty: boolean
  x: number
  y: number
  w: number
  h: number
}

const dash = '—'
const num = (v: number | undefined, digits: number, unit = ''): string =>
  v === undefined || v !== v ? dash : `${v.toFixed(digits)}${unit}`
const ms = (digits: number) => (v: number) => num(v, digits, 'ms')
const bytes = (v: number | undefined): string =>
  v === undefined || v !== v ? dash : v < 1024 ? `${Math.round(v)}B` : `${(v / 1024).toFixed(1)}kB`

function chart(label: string, capacity: number, format: (v: number) => string, higher = false): Chart {
  return { label, ring: new Ring(capacity), budget: 0, higher, format, text: dash, dirty: true, x: 0, y: 0, w: 0, h: 0 }
}

/** What the card says about the fast path, from the client's and the server's numbers. */
export function fastPathText(wanted: boolean, st: WorldStats): string {
  if (!wanted) return 'off (?fast=0)'
  if (st.server && st.server.fastSeats === undefined) return 'none on the server'
  return st.fastPath ? 'up' : 'down, frames on the WebSocket'
}

/**
 * Builds the card inside `root` and returns the hooks that feed it. `netSim` reads the simulated network in force;
 * `fastWanted` says whether this page asked for the fast path.
 */
export function createProfiler(
  root: HTMLElement,
  netSim: () => { delayMs: number; jitterMs: number },
  fastWanted: boolean,
): Profiler {
  const cols = [document.createElement('div'), document.createElement('div')] as const
  const numbers = document.createElement('div')
  numbers.className = 'pf-numbers'
  cols[1].className = 'net'
  numbers.append(...cols)

  const line = (col: 0 | 1, label: string, opts: { sub?: boolean; net?: boolean } = {}) => {
    const row = document.createElement('div')
    row.className = `pf-line${opts.sub ? ' sub' : ''}${opts.net ? ' net' : ''}`
    row.textContent = `${label}: `
    const value = document.createElement('span')
    row.append(value)
    cols[col].append(row)
    return value
  }
  const heading = (label: string) => {
    const row = document.createElement('div')
    row.className = 'pf-line head'
    row.textContent = label
    cols[0].append(row)
    return row
  }
  const t = {
    fps: line(0, 'FPS'),
    cpu: line(0, 'CPU'),
    gpu: line(0, 'GPU'),
    draws: line(0, 'Draws'),
    phases: heading('Phases:'),
    update: line(0, 'update', { sub: true }),
    render: line(0, 'render', { sub: true }),
    rtt: line(0, 'Round trip', { net: true }),
    sim: line(0, 'Simulated', { net: true }),
    seats: line(0, 'Seats', { net: true }),
    commands: line(0, 'Commands', { net: true }),
    counts: line(0, 'applied / handled / rejected / superseded', { sub: true, net: true }),
    fast: line(0, 'Fast path', { net: true }),
    fastLost: line(0, 'lost / fallbacks / trimmed', { sub: true, net: true }),
    fastServer: line(0, 'server', { sub: true, net: true }),
    delay: line(1, 'Render delay'),
    lateness: line(1, 'lateness', { sub: true }),
    jitter: line(1, 'jitter', { sub: true }),
    lead: line(1, 'Prediction'),
    correction: line(1, 'correction', { sub: true }),
    framesIn: line(1, 'Frames in'),
    since: line(1, 'since last', { sub: true }),
    tick: line(1, 'Server tick'),
    tickMean: line(1, 'mean', { sub: true }),
    tickMax: line(1, 'max', { sub: true }),
    tickRate: line(1, 'Tick rate'),
    dropped: line(1, 'dropped', { sub: true }),
  }

  const canvas = document.createElement('canvas')
  const legend = document.createElement('div')
  legend.className = 'pf-legend'
  for (const [colour, label] of [
    [COLOURS[0], '60fps · within'],
    [COLOURS[1], '30fps · over'],
    [COLOURS[2], 'slow · far over'],
    [CPU, 'CPU'],
    [NEUTRAL, 'no budget'],
  ] as const) {
    const item = document.createElement('span')
    const swatch = document.createElement('i')
    swatch.style.background = colour
    item.append(swatch, label)
    legend.append(item)
  }

  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.tabIndex = -1
  toggle.className = 'pf-toggle'
  toggle.addEventListener('mousedown', (e) => e.preventDefault())
  let collapsed = false
  try {
    collapsed = localStorage.getItem(STORE_KEY) === '1'
  } catch {}
  const showCollapsed = () => {
    root.classList.toggle('collapsed', collapsed)
    toggle.textContent = collapsed ? '+' : '−'
    toggle.title = collapsed ? 'show charts' : 'numbers only'
  }
  toggle.addEventListener('click', () => {
    collapsed = !collapsed
    try {
      localStorage.setItem(STORE_KEY, collapsed ? '1' : '0')
    } catch {}
    showCollapsed()
    relayout()
  })
  showCollapsed()
  root.append(toggle, numbers, canvas, legend)

  const frameChart = chart('frame time', 120, ms(1))
  frameChart.budget = 1000 / 60
  const cpuRing = new Ring(120)
  const c = {
    rtt: chart('round trip', 60, ms(0)),
    delay: chart('render delay', 60, ms(0)),
    lateness: chart('lateness', 60, ms(0)),
    jitter: chart('jitter', 60, ms(1)),
    lead: chart('prediction lead', 60, (v) => num(v, 1, ' ticks')),
    correction: chart('correction', 60, (v) => num(v, 2)),
    framesIn: chart('frames in', 60, (v) => num(v, 1, '/s'), true),
    bytes: chart('frame size', 60, bytes),
    since: chart('since last frame', 60, ms(0)),
    pending: chart('pending commands', 60, (v) => num(v, 0)),
    tick: chart('server tick (max)', 60, ms(2)),
    tickRate: chart('tick rate', 60, (v) => num(v, 1, '/s'), true),
  }
  const netCharts = Object.values(c)

  const ctx = canvas.getContext('2d')!
  let world: ProfiledWorld | undefined
  let server: WorldServerStats | undefined
  let nextSample = 0
  let cssW = 0

  const STRIP_H = 46
  const SMALL_H = 32
  const GAP = 4
  function relayout(): void {
    cssW = canvas.clientWidth
    if (collapsed || cssW === 0) return
    const rows = world ? 6 : 0
    const cssH = STRIP_H + rows * (SMALL_H + GAP)
    canvas.style.height = `${cssH}px`
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    Object.assign(frameChart, { x: 0, y: 0, w: cssW, h: STRIP_H, dirty: true })
    const half = (cssW - GAP) / 2
    netCharts.forEach((ch, i) => {
      Object.assign(ch, {
        x: i % 2 ? half + GAP : 0,
        y: STRIP_H + GAP + Math.floor(i / 2) * (SMALL_H + GAP),
        w: half,
        h: SMALL_H,
        dirty: true,
      })
    })
  }
  new ResizeObserver(relayout).observe(canvas)
  window.addEventListener('resize', relayout)

  function dashed(ch: Chart, value: number, max: number, top: number, height: number): void {
    const y = Math.round(top + height - (value / max) * height) + 0.5
    ctx.strokeStyle = BUDGET
    ctx.lineWidth = 1
    ctx.setLineDash(DASH)
    ctx.beginPath()
    ctx.moveTo(ch.x, y)
    ctx.lineTo(ch.x + ch.w, y)
    ctx.stroke()
    ctx.setLineDash(SOLID)
  }

  function draw(ch: Chart, overlay?: Ring): void {
    ch.dirty = false
    const { x, y, w, h, ring, budget } = ch
    ctx.clearRect(x, y, w, h)
    ctx.fillStyle = STRIP
    ctx.fillRect(x, y, w, h)
    const top = y + 14
    const height = h - 15
    const bottom = top + height
    const max = chartMax(ring.peak(), ch === frameChart ? budget * 2 : budget)
    const bw = w / ring.capacity
    const gap = bw >= 3 ? 1 : 0
    for (let i = 0; i < ring.size; i++) {
      const v = ring.at(i)
      const bh = barHeight(v, max, height)
      if (!bh) continue
      ctx.fillStyle = budget > 0 ? COLOURS[budgetLevel(v, budget, ch.higher)] : NEUTRAL
      ctx.fillRect(x + w - (ring.size - i) * bw, bottom - bh, bw - gap, bh)
    }
    if (overlay) {
      ctx.fillStyle = CPU
      for (let i = 0; i < overlay.size; i++) {
        const bh = barHeight(overlay.at(i), max, height)
        if (bh) ctx.fillRect(x + w - (overlay.size - i) * bw, bottom - bh, bw - gap, bh)
      }
    }
    if (budget > 0) {
      dashed(ch, budget, max, top, height)
      if (ch === frameChart) dashed(ch, budget * 2, max, top, height)
    }
    ctx.font = FONT
    ctx.textBaseline = 'top'
    ctx.fillStyle = LABEL
    ctx.textAlign = 'left'
    ctx.fillText(ch.label, x + 4, y + 2)
    ctx.fillStyle = VALUE
    ctx.textAlign = 'right'
    ctx.fillText(ch.text, x + w - 4, y + 2)
  }

  const set = (el: HTMLElement, text: string) => {
    if (el.textContent !== text) el.textContent = text
  }

  function sample(fs: FrameStats, st: WorldStats | undefined): void {
    const mean = frameChart.ring.mean()
    frameChart.text = ms(1)(mean)
    set(t.fps, fs.fps ? `${fs.fps} (${ms(1)(mean)})` : dash)
    set(t.cpu, ms(2)(fs.cpuUpdateTime + fs.cpuRenderTime))
    set(t.gpu, num(fs.gpuFrameTime, 2, 'ms'))
    set(t.draws, String(fs.drawCallCount))
    set(t.update, ms(2)(fs.cpuUpdateTime))
    set(t.render, ms(2)(fs.cpuRenderTime))
    if (!st || !world) return

    const push = (ch: Chart, v: number | undefined) => {
      ch.ring.push(v)
      ch.text = v === undefined ? dash : ch.format(v)
      ch.dirty = true
    }
    push(c.rtt, st.rttMs)
    push(c.delay, st.renderDelayMs)
    push(c.lateness, st.latenessMs)
    push(c.jitter, st.jitterMs)
    push(c.lead, st.predictionLeadTicks)
    push(c.correction, st.correction)
    push(c.framesIn, st.framesPerSecond)
    push(c.bytes, st.frameBytes)
    push(c.since, st.msSinceFrame)
    push(c.pending, st.pendingCommands)

    const sim = netSim()
    set(t.rtt, ms(0)(st.rttMs ?? NaN))
    set(t.sim, sim.delayMs || sim.jitterMs ? `${sim.delayMs}ms${sim.jitterMs ? ` ±${sim.jitterMs}` : ''} each way` : 'off')
    set(t.delay, st.renderDelayMs ? `${ms(0)(st.renderDelayMs)} (${num(st.renderDelayTicks, 1)} ticks)` : ms(0)(st.renderDelayMs))
    set(t.lateness, ms(0)(st.latenessMs ?? NaN))
    set(t.jitter, ms(1)(st.jitterMs))
    set(t.lead, `${num(st.predictionLeadTicks, 1)} ticks`)
    set(t.correction, num(st.correction, 3))
    set(t.framesIn, `${num(st.framesPerSecond, 1)}/s (${bytes(st.frameBytes)})`)
    set(t.since, ms(0)(st.msSinceFrame))
    set(t.commands, `${st.pendingCommands} pending of ${st.commandsSent} sent`)
    set(t.counts, `${st.commandsApplied} / ${st.commandsHandled} / ${st.commandsRejected} / ${st.commandsSuperseded}`)
    set(t.fast, fastPathText(fastWanted, st))
    set(t.fastLost, `${st.fastFramesLost} / ${st.fastFallbacks} / ${st.fastPacketsTrimmed}`)
    const s = st.server
    const budget = world.tickRate > 0 ? 1000 / world.tickRate : 0
    set(t.tick, s ? `${ms(2)(s.tickMsLast)}${budget ? ` of ${ms(1)(budget)}` : ''}` : dash)
    set(t.tickMean, s ? ms(2)(s.tickMsMean) : dash)
    set(t.tickMax, s ? ms(2)(s.tickMsMax) : dash)
    set(t.tickRate, s ? `${num(s.ticksPerSecond, 1)} of ${world.tickRate}/s` : dash)
    set(t.dropped, s ? String(s.ticksDropped) : dash)
    set(t.seats, s ? `${s.seated} seated · ${s.away} away` : dash)
    set(
      t.fastServer,
      s?.fastSeats !== undefined
        ? `${s.fastSeats} seats · ${bytes(s.fastFrameBytes)} · ${s.fastFramesTooLarge ?? 0} too large · ${s.fastFallbacks ?? 0} fallbacks`
        : dash,
    )
  }

  return {
    frame(fs) {
      frameChart.ring.push(fs.frameTime)
      cpuRing.push(fs.cpuUpdateTime + fs.cpuRenderTime)
      frameChart.dirty = true
      const st = world?.stats()
      if (st && st.server !== server) {
        server = st.server
        c.tick.ring.push(server?.tickMsMax)
        c.tick.text = server ? c.tick.format(server.tickMsMax) : dash
        c.tickRate.ring.push(server?.ticksPerSecond)
        c.tickRate.text = server ? c.tickRate.format(server.ticksPerSecond) : dash
        c.tick.dirty = c.tickRate.dirty = true
      }
      const now = performance.now()
      if (now >= nextSample) {
        nextSample = now + SAMPLE_MS
        sample(fs, st)
      }
      if (collapsed || cssW === 0) return
      if (frameChart.dirty) draw(frameChart, cpuRing)
      if (world) for (const ch of netCharts) if (ch.dirty) draw(ch)
    },
    setWorld(next) {
      if (next === world) return
      world = next
      server = undefined
      for (const ch of netCharts) {
        ch.ring.clear()
        ch.text = dash
      }
      if (next) {
        c.framesIn.budget = next.sendRate
        c.since.budget = next.sendRate > 0 ? 1000 / next.sendRate : 0
        c.tick.budget = next.tickRate > 0 ? 1000 / next.tickRate : 0
        c.tickRate.budget = next.tickRate
      }
      root.classList.toggle('bound', !!next)
      relayout()
    },
  }
}
