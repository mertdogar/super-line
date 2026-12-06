import { getLogger } from '@logtape/logtape'
import { SuperLineError, validateSync } from '@super-line/core'
import type { ConnDescriptor } from '@super-line/core'
import type { Conn, PluginContext, ServerCollectionHandle, SuperLinePlugin } from '@super-line/server'
import { encodedBytes } from './bytes.js'
import { decodePacket, encodeFrame } from './fast.js'
import type { FastPathServer, FastPathServerLink } from './fast.js'
import { CommandRejected, WORLDS_COLLECTION } from './index.js'
import { applyPatch, diff } from './patch.js'
import type { StatePatch } from './patch.js'
import { isJson } from './schema.js'
import type {
  AnyWorld,
  ClockReading,
  CommandAnswer,
  JoinResult,
  MessageOf,
  MultiplayerSurface,
  PatchFrame,
  PlayerContext,
  PlayerId,
  ProfileOf,
  StateFrame,
  StateOf,
  WorldContext,
  WorldRow,
  WorldServerStats,
} from './index.js'

export type { FastPathServer, FastPathServerLink } from './fast.js'

type Awaitable<T> = T | Promise<T>

const log = getLogger(['super-line', 'plugin-multiplayer', 'server'])

export interface AuthorizeArgs<Ctx> {
  joiner: ConnDescriptor
  player: PlayerId
  world: string
  exists: boolean
  ctx: Ctx
}

export type AuthorizeVerdict<W extends AnyWorld> =
  | false
  | ([ProfileOf<W>] extends [undefined] ? true : { profile: ProfileOf<W> })

export interface MultiplayerServerOptions<W extends AnyWorld, Ctx> {
  world: W
  /** The one world id this server hosts (a Durable Object's name), or `null` to host any. */
  onlyWorld: string | null
  /** Who may take a seat. Deny-by-default: a missing hook or `false` rejects with `FORBIDDEN`. */
  authorize: (args: AuthorizeArgs<Ctx>) => Awaitable<AuthorizeVerdict<W>>
  /** How long a dropped player's seat is held for a reconnect before the game hears `onLeave`. Default 30 000; `0` leaves at once. */
  seatGraceMs?: number
  /** How often a ticking world saves its row, in milliseconds. Default 5 000. */
  saveEveryMs?: number
  /**
   * Measure each world: tick and save durations, tick rate, frame size and counts. The numbers ride in every
   * `mpClock` response and in `worlds.get` / `worlds.list`. Default `false`: nothing is measured.
   */
  stats?: boolean
  /**
   * `'patch'` sends each state frame as a `StatePatch` of what changed since the previous one; a join, a rejoin and
   * a resync still get the whole state. Default `'whole'`: every frame carries the whole state.
   */
  frames?: 'whole' | 'patch'
  /**
   * The state a new world starts from, given its id. Runs only when a join creates the world (no row, not in memory);
   * its result must be plain JSON that fits the state schema, else the join fails and no world is made. Default:
   * the world's own `initialState()`.
   */
  initialState?: (world: string) => Awaitable<StateOf<W>>
  /**
   * A second, lossy route to each seat for state frames and fast commands, beside its connection. Used only by a world
   * with a `tickRate`. Default: none, and nothing changes.
   */
  fastPath?: FastPathServer
  /**
   * How long a seat on the fast path may go without acknowledging a newer frame before its frames go back to its
   * connection. Default 1 000.
   */
  fastPathFallbackMs?: number
}

export interface WorldInfo<State> {
  id: string
  tick: number
  state: State
  seats: { player: PlayerId; profile: unknown }[]
  /** Loaded and holding a seat on this node. */
  live: boolean
  updatedAt: number
  /** A live world's numbers, when the kit runs with `stats: true`. */
  stats?: WorldServerStats
}

export type WorldSummary = Omit<WorldInfo<unknown>, 'state'>

export interface MultiplayerWorlds<State, Msg = never> {
  /** The live in-memory world, else its saved row. */
  get(id: string): Promise<WorldInfo<State> | undefined>
  list(): Promise<WorldSummary[]>
  /** End a world: its row is deleted and every seated connection gets `mp.closed { reason: 'deleted' }`. */
  delete(id: string): Promise<boolean>
  /**
   * Change a world from the server, as a command with no sender: `fn` runs on a copy, so a throw (or `reject()`)
   * leaves the state untouched and rethrows; then the world is saved and framed and its messages sent. Loads the
   * world from its row if it is not live; resolves `false` when it does not exist.
   */
  run(id: string, fn: (state: State, ctx: WorldContext<Msg>) => void): Promise<boolean>
  /**
   * End a seat now, held or away: `onLeave` runs and others hear `left`. Its connection gets
   * `mp.closed { reason: 'removed', detail: opts.reason }` and stays open. Resolves `false` for an unknown world or seat.
   */
  removeSeat(id: string, player: PlayerId, opts?: { reason?: string }): Promise<boolean>
}

export interface MultiplayerServer<W extends AnyWorld> {
  plugin: SuperLinePlugin<MultiplayerSurface<W>>
  worlds: MultiplayerWorlds<StateOf<W>, MessageOf<W>>
}

interface Seat {
  profile: unknown
  conn?: Conn
  grace?: ReturnType<typeof setTimeout>
  fast?: FastSeat
  /** The next frame to this seat's connection must be whole: it is coming back from the fast path. */
  whole?: boolean
}

interface FastSeat {
  id: number
  link?: FastPathServerLink
  opened: number
  /** Frames go to this seat over the fast path. */
  on: boolean
  /** The seat acknowledged a fast frame, so its connection no longer gets frames. */
  confirmed: boolean
  /** When a newer frame last arrived at the seat over the fast path, or the fast path was last tried. */
  heard: number
  /** The newest frame the seat holds, from either route: what its next fast frame is patched against. */
  ack?: number
  /** The newest frame of this run the seat got over the fast path. */
  seen: number
  /** The first frame of this run on the fast path: an older ack cannot be trusted as a baseline. */
  since: number
  /** Failed tries since the last confirmed run, and when the next may start. */
  tries: number
  retryAt: number
}

interface Clock {
  at: number
  tick: number
  epoch: string
  timer?: ReturnType<typeof setTimeout>
}

interface World {
  id: string
  state: unknown
  tick: number
  seats: Map<PlayerId, Seat>
  acks: Record<PlayerId, number>
  clock?: Clock
  persisted: boolean
  updatedAt: number
  saving?: Promise<void>
  queued?: Promise<void>
  deleted?: boolean
  meter: Meter | undefined
  n: number
  base?: unknown
  history: Map<number, unknown>
}

interface Meter extends Omit<WorldServerStats, 'seated' | 'away' | 'fastSeats'> {
  window: { since: number; ticks: number; sum: number; max: number }
}

type Outbox = Array<{ to: PlayerId | null; message: unknown }>

const roomOf = (id: string): string => `mp:${id}`

const MAX_CATCH_UP = 5

/** How many recent frames a world keeps to patch a fast seat against. */
const HISTORY = 64

/** How long a seat's fast path must stand before the seat may replace it with a new one. */
const MIN_LINK_AGE_MS = 500

const NO_BACKEND =
  'plugin-multiplayer saves each world as a row: pass `collections` to createSuperLineServer, e.g. `memoryCollections()`'

const newEpoch = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

export function multiplayer<W extends AnyWorld, Ctx = unknown>(
  opts: MultiplayerServerOptions<W, Ctx>,
): MultiplayerServer<W> {
  const game = opts.world as AnyWorld
  const worlds = new Map<string, World>()
  const loading = new Map<string, Promise<World | undefined>>()
  const seeding = new Map<string, Promise<World>>()
  const patches = opts.frames === 'patch'
  let sl: PluginContext | undefined
  let disposed = false
  let rebuilt: Promise<void> = Promise.resolve()

  const graceMs = opts.seatGraceMs ?? 30_000
  const saveEveryMs = opts.saveEveryMs ?? 5_000
  const tickRate = game.tickRate ?? 0
  const sendRate = tickRate ? (game.sendRate ?? Math.min(10, tickRate)) : 0

  const period = tickRate ? 1000 / tickRate : 0
  const fastPath = tickRate ? opts.fastPath : undefined
  const fallbackMs = opts.fastPathFallbackMs ?? 1_000
  const tracked = patches || fastPath !== undefined

  const context = (): PluginContext => {
    if (!sl) throw new Error('plugin-multiplayer is not mounted on a super-line server')
    return sl
  }

  const newMeter = (): Meter | undefined =>
    opts.stats
      ? {
          tickMsLast: 0,
          tickMsMean: 0,
          tickMsMax: 0,
          ticksPerSecond: 0,
          ticksDropped: 0,
          frameBytes: 0,
          framesSent: 0,
          saveMs: 0,
          ...(fastPath ? { fastFallbacks: 0, fastFrameBytes: 0, fastFramesSent: 0, fastFramesTooLarge: 0 } : {}),
          window: { since: Date.now(), ticks: 0, sum: 0, max: 0 },
        }
      : undefined

  const statsOf = (w: World, m: Meter): WorldServerStats => {
    let seated = 0
    let fastSeats = 0
    for (const seat of w.seats.values()) {
      if (seat.conn) seated++
      if (seat.fast?.confirmed) fastSeats++
    }
    const { window: _window, ...numbers } = m
    return { ...numbers, seated, away: w.seats.size - seated, ...(fastPath ? { fastSeats } : {}) }
  }

  const closeWindow = (m: Meter, now: number): void => {
    const win = m.window
    const elapsed = now - win.since
    if (elapsed < 1000) return
    m.ticksPerSecond = (win.ticks * 1000) / elapsed
    m.tickMsMean = win.ticks ? win.sum / win.ticks : 0
    m.tickMsMax = win.max
    m.window = { since: now, ticks: 0, sum: 0, max: 0 }
  }

  const rows = (): ServerCollectionHandle<WorldRow> =>
    context().collection(WORLDS_COLLECTION) as ServerCollectionHandle<WorldRow>

  const dueAt = (c: Clock, n: number): number => c.at + (n - c.tick) * period

  const reading = (w: World): ClockReading =>
    w.clock
      ? { tick: w.tick, ms: Math.round(Date.now() - dueAt(w.clock, w.tick)), epoch: w.clock.epoch }
      : { tick: w.tick }

  const frameOf = (w: World, state = w.state): StateFrame<unknown> => ({
    world: w.id,
    ...reading(w),
    acks: { ...w.acks },
    ...(tracked ? { n: w.n } : {}),
    state,
  })

  const seatsOf = (w: World): WorldRow['seats'] => [...w.seats].map(([player, { profile }]) => ({ player, profile }))

  const worldContext = (w: World, outbox: Outbox): WorldContext<unknown> => ({
    tick: w.tick,
    now: Date.now(),
    players: [...w.seats.keys()],
    predicting: false,
    send: (to, message) => outbox.push({ to, message }),
    broadcast: (message) => outbox.push({ to: null, message }),
  })

  const contextFor = (w: World, outbox: Outbox, player: PlayerId, profile: unknown): PlayerContext<unknown, unknown> => ({
    ...worldContext(w, outbox),
    player,
    profile,
  })

  const flush = (w: World, outbox: Outbox): void => {
    for (const { to, message } of outbox) {
      if (to === null) context().room(roomOf(w.id)).broadcast('mp.message', { world: w.id, message })
      else {
        const seat = w.seats.get(to)
        if (seat?.conn) context().toConn(seat.conn.id).emit('mp.message', { world: w.id, message })
      }
    }
  }

  const advance = (w: World, whole: boolean): StatePatch | null | undefined => {
    w.n++
    const patch = whole ? null : diff(w.base, w.state)
    if (patch === null) w.base = structuredClone(w.state)
    else if (patch) w.base = applyPatch(w.base, structuredClone(patch))
    if (fastPath) {
      w.history.set(w.n, w.base)
      w.history.delete(w.n - HISTORY)
    }
    return patch
  }

  const fallBack = (w: World, seat: Seat): void => {
    seat.whole = true
    if (w.meter) w.meter.fastFallbacks = (w.meter.fastFallbacks ?? 0) + 1
  }

  /** Frames for the seat leave the fast path: its connection gets them again, whole first if it had stopped. */
  const stopFast = (w: World, seat: Seat, f: FastSeat, now: number): void => {
    f.on = false
    if (f.confirmed) {
      f.confirmed = false
      f.tries = 0
      f.retryAt = 0
      fallBack(w, seat)
    } else f.retryAt = now + Math.min(30_000, fallbackMs * 2 ** f.tries++)
  }

  /**
   * Send each seat on the fast path this frame, as a patch against the frame it acknowledged or whole. Returns the seats
   * whose frame is larger than their link carries: their connection gets it whole.
   */
  const sendFast = (w: World, whole: boolean): Set<Seat> => {
    const now = Date.now()
    const clock = reading(w)
    const bodies = new Map<number, { json: string; whole: boolean }>()
    const large = new Set<Seat>()
    let frames = 0
    let bytes = 0
    for (const [player, seat] of w.seats) {
      const f = seat.fast
      if (!f?.on) continue
      if (now - f.heard > fallbackMs) {
        stopFast(w, seat, f, now)
        continue
      }
      if (whole) f.ack = undefined
      const base = f.ack === undefined ? undefined : w.history.get(f.ack)
      const key = base === undefined ? -1 : f.ack!
      let out = bodies.get(key)
      if (!out) {
        const patch = base === undefined ? null : diff(base, w.base)
        out =
          patch === null
            ? { json: JSON.stringify({ state: w.base }), whole: true }
            : { json: JSON.stringify({ base: key, patch: patch ?? {} }), whole: false }
        bodies.set(key, out)
      }
      const acked = w.acks[player]
      const data = encodeFrame({ n: w.n, ...clock, acks: acked === undefined ? {} : { [player]: acked } }, out.json)
      if (out.whole) f.since = whole ? w.n : Math.min(f.since, w.n)
      if (data.byteLength > (f.link?.maxBytes ?? Infinity)) {
        large.add(seat)
        continue
      }
      f.link?.send(data)
      frames++
      bytes += data.byteLength
    }
    if (w.meter) {
      w.meter.fastFramesTooLarge = (w.meter.fastFramesTooLarge ?? 0) + large.size
      w.meter.fastFrameBytes = frames ? bytes / frames : 0
      w.meter.fastFramesSent = (w.meter.fastFramesSent ?? 0) + frames
    }
    return large
  }

  const sendFrame = (w: World, whole = false): void => {
    let frame: StateFrame<unknown> | PatchFrame
    if (!tracked) frame = frameOf(w)
    else {
      const patch = advance(w, whole)
      frame =
        patches && patch !== null
          ? { world: w.id, ...reading(w), acks: { ...w.acks }, n: w.n, patch: patch ?? {} }
          : frameOf(w, w.base)
    }
    const large = fastPath ? sendFast(w, whole) : undefined
    const seats = [...w.seats.values()]
    let sent = true
    if (!fastPath || !seats.some((seat) => seat.fast?.confirmed || seat.whole))
      context().room(roomOf(w.id)).broadcast('mp.state', frame)
    else {
      sent = false
      for (const seat of seats) {
        if (!seat.conn || (seat.fast?.confirmed && !large?.has(seat))) continue
        context()
          .toConn(seat.conn.id)
          .emit('mp.state', seat.whole || large?.has(seat) ? frameOf(w, w.base) : frame)
        seat.whole = undefined
        sent = true
      }
    }
    if (!w.meter) return
    w.meter.frameBytes = sent ? encodedBytes(context().serializer.encode({ t: 'evt', e: 'mp.state', d: frame })) : 0
    if (sent) w.meter.framesSent++
  }

  const write = async (w: World): Promise<void> => {
    if (w.deleted || disposed) return
    const row: WorldRow = {
      id: w.id,
      state: structuredClone(w.state),
      tick: w.tick,
      seats: seatsOf(w),
      updatedAt: Date.now(),
    }
    const started = performance.now()
    try {
      if (w.persisted) await rows().update(row)
      else {
        await rows().insert(row)
        w.persisted = true
      }
      w.updatedAt = row.updatedAt
    } catch (error) {
      log.error('Saving world {world} failed; it keeps running from memory: {error}', { world: w.id, error })
    }
    if (w.meter) w.meter.saveMs = performance.now() - started
  }

  const save = (w: World): Promise<void> => {
    if (w.saving)
      return (w.queued ??= w.saving.then(() => {
        w.queued = undefined
        return save(w)
      }))
    return (w.saving = write(w).finally(() => {
      w.saving = undefined
    }))
  }

  const runTick = (w: World): void => {
    const started = w.meter ? performance.now() : 0
    w.tick++
    const outbox: Outbox = []
    try {
      game.onTick?.(w.state, { ...worldContext(w, outbox), dt: 1 / tickRate })
    } catch (error) {
      log.error('onTick threw in world {world} at tick {tick}: {error}', { world: w.id, tick: w.tick, error })
    }
    flush(w, outbox)
    const m = w.meter
    if (!m) return
    const ms = performance.now() - started
    m.tickMsLast = ms
    m.window.ticks++
    m.window.sum += ms
    m.window.max = Math.max(m.window.max, ms)
  }

  const arm = (w: World, c: Clock): void => {
    c.timer = setTimeout(() => wake(w, c), Math.max(1, Math.ceil(dueAt(c, w.tick + 1) - Date.now())))
  }

  const crossed = (before: number, after: number, perSecond: number): boolean =>
    Math.floor((after * perSecond) / tickRate) > Math.floor((before * perSecond) / tickRate)

  const wake = (w: World, c: Clock): void => {
    const now = Date.now()
    const due = Math.floor((now - c.at) / period + 1e-6) - (w.tick - c.tick)
    const before = w.tick
    for (let i = 0; i < Math.min(due, MAX_CATCH_UP); i++) runTick(w)
    const fresh = due > MAX_CATCH_UP
    if (fresh) {
      Object.assign(c, { at: now, tick: w.tick, epoch: newEpoch() })
      if (w.meter) w.meter.ticksDropped += due - MAX_CATCH_UP
    }
    if (w.meter) closeWindow(w.meter, now)
    if (crossed(before, w.tick, sendRate) || (fresh && tracked)) sendFrame(w, fresh)
    if (crossed(before, w.tick, 1000 / saveEveryMs)) void save(w)
    arm(w, c)
  }

  const startClock = (w: World): void => {
    if (!tickRate || w.clock) return
    w.clock = { at: Date.now(), tick: w.tick, epoch: newEpoch() }
    if (w.meter) w.meter.window = { since: w.clock.at, ticks: 0, sum: 0, max: 0 }
    arm(w, w.clock)
  }

  const stopClock = (w: World): void => {
    if (!w.clock) return
    clearTimeout(w.clock.timer)
    w.clock = undefined
    sendFrame(w)
  }

  const joined = (w: World, player: PlayerId): JoinResult<unknown> => {
    if (tracked) sendFrame(w)
    return { seat: player, tickRate, sendRate, maxPlayers: game.maxPlayers, frame: frameOf(w, tracked ? w.base : w.state) }
  }

  const profileOf = (verdict: true | { profile: unknown }): unknown => {
    if (verdict === true) return undefined
    if (!game.profile) return verdict.profile
    try {
      return validateSync(game.profile, verdict.profile)
    } catch (error) {
      log.error('authorize returned a profile that fails the world profile schema: {error}', { error })
      throw new SuperLineError('INTERNAL', 'Invalid profile from authorize')
    }
  }

  const closeFast = (seat: Seat): FastSeat | undefined => {
    const f = seat.fast
    seat.fast = undefined
    f?.link?.close()
    return f
  }

  const endFast = (w: World, seat: Seat): void => {
    if (closeFast(seat)?.confirmed) fallBack(w, seat)
  }

  const away = (w: World, player: PlayerId, seat: Seat): void => {
    closeFast(seat)
    seat.whole = undefined
    seat.conn = undefined
    seat.grace = setTimeout(() => vacate(w, player, seat), graceMs)
  }

  const fromRow = (row: WorldRow): World => {
    let state: unknown
    try {
      state = validateSync(game.state, row.state)
    } catch (error) {
      log.error('World {world} has a saved state that fails the state schema: {error}', { world: row.id, error })
      throw new SuperLineError('STATE_INVALID', `The saved state of world '${row.id}' no longer fits the world's schema`)
    }
    const w: World = {
      id: row.id,
      state,
      tick: row.tick,
      seats: new Map(),
      acks: {},
      persisted: true,
      updatedAt: row.updatedAt,
      meter: newMeter(),
      n: 0,
      history: new Map(),
    }
    for (const { player, profile } of row.seats) {
      const seat: Seat = { profile }
      w.seats.set(player, seat)
      away(w, player, seat)
    }
    if (w.seats.size) startClock(w)
    return w
  }

  const load = (id: string): Promise<World | undefined> => {
    const live = worlds.get(id)
    if (live) return Promise.resolve(live)
    let pending = loading.get(id)
    if (!pending) {
      pending = rows()
        .read(id)
        .then((row) => {
          if (worlds.has(id)) return worlds.get(id)
          if (!row) return undefined
          const w = fromRow(row)
          worlds.set(id, w)
          return w
        })
        .finally(() => loading.delete(id))
      loading.set(id, pending)
    }
    return pending
  }

  function vacate(w: World, player: PlayerId, seat: Seat): Promise<void> {
    const outbox: Outbox = []
    clearTimeout(seat.grace)
    closeFast(seat)
    game.onLeave?.(w.state, contextFor(w, outbox, player, seat.profile))
    w.seats.delete(player)
    delete w.acks[player]
    const saved = save(w)
    if (w.seats.size === 0) stopClock(w)
    if (seat.conn) context().room(roomOf(w.id)).remove(seat.conn)
    context().room(roomOf(w.id)).broadcast('mp.seat', { world: w.id, player, change: 'left' })
    if (!tickRate) sendFrame(w)
    flush(w, outbox)
    return saved
  }

  function seatedOrThrow(id: string, conn: Conn): { w: World; player: PlayerId; seat: Seat } {
    const w = worlds.get(id)
    const player = conn.principal ?? conn.id
    const seat = w?.seats.get(player)
    if (!w || !seat || seat.conn !== conn) throw new SuperLineError('NOT_SEATED', `Not seated in world '${id}'`)
    return { w, player, seat }
  }

  function assertRoom(w: World | undefined): void {
    if (w && w.seats.size >= game.maxPlayers) throw new SuperLineError('WORLD_FULL', 'Every seat in this world is held')
  }

  async function bind(w: World, player: PlayerId, seat: Seat, conn: Conn): Promise<void> {
    const room = context().room(roomOf(w.id))
    if (seat.conn) {
      context().toConn(seat.conn.id).emit('mp.closed', { world: w.id, reason: 'replaced' })
      room.remove(seat.conn)
      closeFast(seat)
    }
    clearTimeout(seat.grace)
    seat.grace = undefined
    seat.conn = conn
    await room.add(conn)
    room.broadcast('mp.seat', { world: w.id, player, change: 'resumed' })
  }

  async function joinAgain(w: World, player: PlayerId, seat: Seat, conn: Conn): Promise<JoinResult<unknown>> {
    if (seat.conn === conn) return joined(w, player)
    await bind(w, player, seat, conn)
    if (!tickRate && !tracked) sendFrame(w)
    return joined(w, player)
  }

  async function seed(id: string): Promise<unknown> {
    if (!opts.initialState) return game.initialState()
    const state = await opts.initialState(id)
    try {
      if (!isJson(state)) throw new TypeError('not plain JSON')
      return validateSync(game.state, state)
    } catch (error) {
      log.error('initialState returned a state for world {world} that is not valid: {error}', { world: id, error })
      throw new SuperLineError('STATE_INVALID', `initialState returned an invalid state for world '${id}'`)
    }
  }

  function create(id: string): Promise<World> {
    let pending = seeding.get(id)
    if (!pending) {
      pending = seed(id)
        .then((state) => {
          let w = worlds.get(id)
          if (!w)
            worlds.set(
              id,
              (w = {
                id,
                state,
                tick: 0,
                seats: new Map(),
                acks: {},
                persisted: false,
                updatedAt: 0,
                meter: newMeter(),
                n: 0,
                history: new Map(),
              }),
            )
          return w
        })
        .finally(() => seeding.delete(id))
      seeding.set(id, pending)
    }
    return pending
  }

  async function rebuild(ctx: PluginContext): Promise<void> {
    await ctx.ready
    for (const name of ctx.local.rooms) {
      if (!name.startsWith('mp:')) continue
      const id = name.slice(3)
      const room = ctx.room(name)
      let w: World | undefined
      try {
        w = await load(id)
      } catch (error) {
        log.error('World {world} could not be rebuilt after a wake: {error}', { world: id, error })
      }
      let bound = false
      for (const conn of [...room.connections].sort((a, b) => a.connectedAt - b.connectedAt)) {
        const player = conn.principal ?? conn.id
        const seat = w?.seats.get(player)
        if (!w || !seat) {
          ctx.toConn(conn.id).emit('mp.closed', { world: id, reason: 'lost' })
          room.remove(conn)
          continue
        }
        await bind(w, player, seat, conn)
        bound = true
      }
      if (w && bound) sendFrame(w, true)
    }
  }

  const runCommand = (w: World, player: PlayerId, seat: Seat, seq: number, command: unknown): CommandAnswer => {
    const outbox: Outbox = []
    const copy = structuredClone(w.state)
    let result: CommandAnswer
    try {
      game.onCommand(copy, command, contextFor(w, outbox, player, seat.profile))
      w.state = copy
      result = { applied: true, tick: w.tick }
    } catch (error) {
      if (error instanceof CommandRejected)
        result = { applied: false, code: error.code, ...(error.reason !== undefined ? { reason: error.reason } : {}) }
      else {
        log.error('onCommand threw in world {world}: {error}', { world: w.id, error })
        result = { applied: false, code: 'INTERNAL' }
      }
    }
    w.acks[player] = Math.max(w.acks[player] ?? 0, seq)
    if (result.applied) {
      if (!tickRate) {
        sendFrame(w)
        void save(w)
      }
      flush(w, outbox)
    }
    return result
  }

  /** A fast command, from a packet or carried ahead of a command on the connection: handled once, in seq order. */
  const runFast = (w: World, player: PlayerId, seat: Seat, seq: number, command: unknown): void => {
    if (seq <= (w.acks[player] ?? 0)) return
    if (game.fast?.(command)) runCommand(w, player, seat, seq, command)
    else w.acks[player] = seq
  }

  const onPacket = (w: World, player: PlayerId, seat: Seat, f: FastSeat, data: Uint8Array): void => {
    const p = decodePacket(data)
    if (!p || w.deleted || !w.clock || p.epoch !== w.clock.epoch) return
    const now = Date.now()
    if (!f.on) {
      if (now >= f.retryAt)
        Object.assign(f, { on: true, confirmed: false, ack: undefined, seen: -1, since: Infinity, heard: now })
    } else {
      if (p.ack !== undefined && p.ack >= f.since) f.ack = Math.max(f.ack ?? 0, p.ack)
      if (p.fast !== undefined && p.fast >= f.since && p.fast > f.seen) {
        f.seen = p.fast
        f.heard = now
        if (!f.confirmed) {
          f.confirmed = true
          f.tries = 0
          seat.whole = undefined
        }
      }
    }
    for (const [seq, raw] of p.commands.sort((a, b) => a[0] - b[0])) {
      if (seq <= (w.acks[player] ?? 0)) continue
      let command: unknown
      try {
        command = validateSync(game.command, raw)
      } catch {
        w.acks[player] = seq
        continue
      }
      runFast(w, player, seat, seq, command)
    }
  }

  const openFast = (w: World, player: PlayerId, seat: Seat, conn: Conn, id: number): FastSeat => {
    const f: FastSeat = {
      id,
      opened: Date.now(),
      on: false,
      confirmed: false,
      heard: 0,
      seen: -1,
      since: Infinity,
      tries: 0,
      retryAt: 0,
    }
    seat.fast = f
    const link = fastPath!.accept(
      { world: w.id, player, connId: conn.id },
      {
        message: (data) => {
          if (seat.fast === f) onPacket(w, player, seat, f, data)
        },
        down: () => {
          if (seat.fast === f) endFast(w, seat)
        },
      },
    )
    f.link = link
    if (seat.fast !== f) link.close()
    return f
  }

  const dropConn = (conn: Conn): void => {
    if (disposed) return
    const player = conn.principal ?? conn.id
    for (const w of worlds.values()) {
      const seat = w.seats.get(player)
      if (seat?.conn !== conn) continue
      if (!graceMs) {
        void vacate(w, player, seat)
        continue
      }
      away(w, player, seat)
      context().room(roomOf(w.id)).broadcast('mp.seat', { world: w.id, player, change: 'dropped' })
      if (!tickRate) sendFrame(w)
    }
  }

  const handlers = {
    mpJoin: async ({ world: id }: { world: string }, ctx: unknown, conn: Conn) => {
      await rebuilt
      if (opts.onlyWorld !== null && id !== opts.onlyWorld)
        throw new SuperLineError('WRONG_WORLD', `This server hosts only world '${opts.onlyWorld}'`)
      const player = conn.principal ?? conn.id
      const loaded = await load(id)
      const held = loaded?.seats.get(player)
      if (loaded && held) return await joinAgain(loaded, player, held, conn)
      assertRoom(loaded)

      const verdict = opts.authorize
        ? await opts.authorize({ joiner: context().describe(conn), player, world: id, exists: loaded !== undefined, ctx: ctx as Ctx })
        : false
      if (!verdict) throw new SuperLineError('FORBIDDEN', 'Join denied')
      const profile = profileOf(verdict as true | { profile: unknown })

      const w = worlds.get(id) ?? (await create(id))
      if (!conn.raw.writable) throw new SuperLineError('DISCONNECTED', 'The connection closed while joining')
      const raced = w.seats.get(player)
      if (raced) return await joinAgain(w, player, raced, conn)
      assertRoom(w)

      const outbox: Outbox = []
      game.onJoin?.(w.state, contextFor(w, outbox, player, profile))
      w.seats.set(player, { conn, profile })
      w.acks[player] = 0
      const saved = save(w)
      startClock(w)
      if (!tickRate) sendFrame(w)
      await saved
      await context().room(roomOf(id)).add(conn)
      context().room(roomOf(id)).broadcast('mp.seat', { world: id, player, change: 'joined' })
      flush(w, outbox)
      return joined(w, player)
    },
    mpLeave: async ({ world: id }: { world: string }, _ctx: unknown, conn: Conn) => {
      await rebuilt
      const { w, player, seat } = seatedOrThrow(id, conn)
      await vacate(w, player, seat)
      return {}
    },
    mpCommand: async (
      {
        world: id,
        seq,
        command,
        before,
      }: { world: string; seq: number; command: unknown; before?: [number, unknown][] },
      _ctx: unknown,
      conn: Conn,
    ): Promise<CommandAnswer> => {
      await rebuilt
      const { w, player, seat } = seatedOrThrow(id, conn)
      if (fastPath && before)
        for (const [s, c] of [...before].sort((a, b) => a[0] - b[0])) if (s < seq) runFast(w, player, seat, s, c)
      return runCommand(w, player, seat, seq, command)
    },
    mpClock: async ({ world: id }: { world: string }, _ctx: unknown, conn: Conn) => {
      await rebuilt
      const { w } = seatedOrThrow(id, conn)
      return w.meter ? { ...reading(w), stats: statsOf(w, w.meter) } : reading(w)
    },
    mpFast: async (
      { world: id, link, signal }: { world: string; link: number; signal: unknown },
      _ctx: unknown,
      conn: Conn,
    ) => {
      await rebuilt
      if (!fastPath) throw new SuperLineError('NO_FAST_PATH', 'This world has no fast path')
      const { w, player, seat } = seatedOrThrow(id, conn)
      let f = seat.fast
      if (f && link < f.id) throw new SuperLineError('CONFLICT', 'A newer fast path is open')
      if (f?.id !== link) {
        if (f && Date.now() - f.opened < MIN_LINK_AGE_MS)
          throw new SuperLineError('CONFLICT', 'The fast path was replaced too recently')
        endFast(w, seat)
        f = openFast(w, player, seat, conn, link)
        if (seat.fast !== f) throw new SuperLineError('UNAVAILABLE', 'The fast path went down while it was opening')
      }
      return await f.link!.signal(signal)
    },
  }

  const info = (w: World): WorldInfo<StateOf<W>> => ({
    id: w.id,
    tick: w.tick,
    state: w.state as StateOf<W>,
    seats: seatsOf(w),
    live: true,
    updatedAt: w.updatedAt,
    ...(w.meter ? { stats: statsOf(w, w.meter) } : {}),
  })

  const isLive = (w: World | undefined): w is World => w !== undefined && w.seats.size > 0

  return {
    plugin: {
      name: 'multiplayer',
      handlers: (ctx) => {
        sl = ctx
        return handlers as unknown as ReturnType<NonNullable<SuperLinePlugin<MultiplayerSurface<W>>['handlers']>>
      },
      onDisconnect: dropConn,
      setup: (ctx) => {
        if (ctx.collectionCoordination === undefined) throw new Error(NO_BACKEND)
        sl = ctx
        rebuilt = rebuild(ctx).catch((error: unknown) => log.error('Rebuilding worlds after a wake failed: {error}', { error }))
        return () => {
          disposed = true
          for (const w of worlds.values()) {
            clearTimeout(w.clock?.timer)
            for (const seat of w.seats.values()) {
              clearTimeout(seat.grace)
              closeFast(seat)
            }
          }
        }
      },
    },
    worlds: {
      async get(id) {
        const w = worlds.get(id)
        if (isLive(w)) return info(w)
        const row = await rows().read(id)
        return row && { ...row, state: row.state as StateOf<W>, live: false }
      },
      async list() {
        const out = new Map<string, WorldSummary>()
        for (const { id, tick, seats, updatedAt } of await rows().snapshot())
          out.set(id, { id, tick, seats, live: false, updatedAt })
        for (const w of worlds.values()) {
          if (!isLive(w)) continue
          const { state: _state, ...summary } = info(w)
          out.set(w.id, summary)
        }
        return [...out.values()]
      },
      async delete(id) {
        const w = worlds.get(id)
        if (w) {
          w.deleted = true
          worlds.delete(id)
          clearTimeout(w.clock?.timer)
          w.clock = undefined
          const room = context().room(roomOf(id))
          for (const seat of w.seats.values()) {
            clearTimeout(seat.grace)
            closeFast(seat)
            if (!seat.conn) continue
            context().toConn(seat.conn.id).emit('mp.closed', { world: id, reason: 'deleted' })
            room.remove(seat.conn)
          }
          await w.queued
          await w.saving
        }
        const row = await rows().read(id)
        if (row) await rows().delete(id)
        return w !== undefined || row !== undefined
      },
      async run(id, fn) {
        await rebuilt
        const w = await load(id)
        if (!w) return false
        const outbox: Outbox = []
        const copy = structuredClone(w.state) as StateOf<W>
        fn(copy, worldContext(w, outbox) as WorldContext<MessageOf<W>>)
        w.state = copy
        if (!w.clock) sendFrame(w)
        flush(w, outbox)
        if (!w.clock) await save(w)
        return true
      },
      async removeSeat(id, player, o) {
        await rebuilt
        const w = await load(id)
        const seat = w?.seats.get(player)
        if (!w || !seat) return false
        if (seat.conn)
          context()
            .toConn(seat.conn.id)
            .emit('mp.closed', { world: id, reason: 'removed', ...(o?.reason !== undefined ? { detail: o.reason } : {}) })
        await vacate(w, player, seat)
        return true
      },
    },
  }
}
