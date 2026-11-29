import { getLogger } from '@logtape/logtape'
import { SuperLineError, validateSync } from '@super-line/core'
import type { ConnDescriptor } from '@super-line/core'
import type { Conn, PluginContext, ServerCollectionHandle, SuperLinePlugin } from '@super-line/server'
import { encodedBytes } from './bytes.js'
import { CommandRejected, WORLDS_COLLECTION } from './index.js'
import type {
  AnyWorld,
  ClockReading,
  CommandResult,
  JoinResult,
  MultiplayerSurface,
  PlayerContext,
  PlayerId,
  ProfileOf,
  StateFrame,
  StateOf,
  WorldContext,
  WorldRow,
  WorldServerStats,
} from './index.js'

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
  /** How often a ticking world saves its row, counted in ticks. Default 5 000. */
  saveEveryMs?: number
  /**
   * Measure each world: tick and save durations, tick rate, frame size and counts. The numbers ride in every
   * `mpClock` response and in `worlds.get` / `worlds.list`. Default `false`: nothing is measured.
   */
  stats?: boolean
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

export interface MultiplayerWorlds<State> {
  /** The live in-memory world, else its saved row. */
  get(id: string): Promise<WorldInfo<State> | undefined>
  list(): Promise<WorldSummary[]>
  /** End a world: its row is deleted and every seated connection gets `mp.closed { reason: 'deleted' }`. */
  delete(id: string): Promise<boolean>
}

export interface MultiplayerServer<W extends AnyWorld> {
  plugin: SuperLinePlugin<MultiplayerSurface<W>>
  worlds: MultiplayerWorlds<StateOf<W>>
}

interface Seat {
  profile: unknown
  conn?: Conn
  grace?: ReturnType<typeof setTimeout>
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
}

interface Meter extends Omit<WorldServerStats, 'seated' | 'away'> {
  window: { since: number; ticks: number; sum: number; max: number }
}

type Outbox = Array<{ to: PlayerId | null; message: unknown }>

const roomOf = (id: string): string => `mp:${id}`

const MAX_CATCH_UP = 5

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
  let sl: PluginContext | undefined
  let disposed = false
  let rebuilt: Promise<void> = Promise.resolve()

  const graceMs = opts.seatGraceMs ?? 30_000
  const saveEveryMs = opts.saveEveryMs ?? 5_000
  const tickRate = game.tickRate ?? 0
  const sendRate = tickRate ? (game.sendRate ?? Math.min(10, tickRate)) : 0

  const period = tickRate ? 1000 / tickRate : 0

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
          window: { since: Date.now(), ticks: 0, sum: 0, max: 0 },
        }
      : undefined

  const statsOf = (w: World, m: Meter): WorldServerStats => {
    let seated = 0
    for (const seat of w.seats.values()) if (seat.conn) seated++
    const { window: _window, ...numbers } = m
    return { ...numbers, seated, away: w.seats.size - seated }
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

  const reading = (w: World): ClockReading => {
    const r: ClockReading = w.clock
      ? { tick: w.tick, ms: Math.round(Date.now() - dueAt(w.clock, w.tick)), epoch: w.clock.epoch }
      : { tick: w.tick }
    if (w.meter) r.stats = statsOf(w, w.meter)
    return r
  }

  const frameOf = (w: World): StateFrame<unknown> => ({ world: w.id, ...reading(w), acks: { ...w.acks }, state: w.state })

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

  const sendFrame = (w: World): void => {
    const frame = frameOf(w)
    context().room(roomOf(w.id)).broadcast('mp.state', frame)
    if (!w.meter) return
    w.meter.frameBytes = encodedBytes(context().serializer.encode({ t: 'evt', e: 'mp.state', d: frame }))
    w.meter.framesSent++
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
    if (due > MAX_CATCH_UP) {
      Object.assign(c, { at: now, tick: w.tick, epoch: newEpoch() })
      if (w.meter) w.meter.ticksDropped += due - MAX_CATCH_UP
    }
    if (w.meter) closeWindow(w.meter, now)
    if (crossed(before, w.tick, sendRate)) sendFrame(w)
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

  const joined = (w: World, player: PlayerId): JoinResult<unknown> => ({
    seat: player,
    tickRate,
    sendRate,
    maxPlayers: game.maxPlayers,
    frame: frameOf(w),
  })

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

  const away = (w: World, player: PlayerId, seat: Seat): void => {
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
    if (!tickRate) sendFrame(w)
    return joined(w, player)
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
      if (w && bound) sendFrame(w)
    }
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
      if (!conn.raw.writable) throw new SuperLineError('DISCONNECTED', 'The connection closed during authorize')
      const profile = profileOf(verdict as true | { profile: unknown })

      let w = worlds.get(id)
      if (!w)
        worlds.set(
          id,
          (w = {
            id,
            state: game.initialState(),
            tick: 0,
            seats: new Map(),
            acks: {},
            persisted: false,
            updatedAt: 0,
            meter: newMeter(),
          }),
        )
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
      { world: id, seq, command }: { world: string; seq: number; command: unknown },
      _ctx: unknown,
      conn: Conn,
    ): Promise<CommandResult> => {
      await rebuilt
      const { w, player, seat } = seatedOrThrow(id, conn)
      const outbox: Outbox = []
      const copy = structuredClone(w.state)
      let result: CommandResult
      try {
        game.onCommand(copy, command, contextFor(w, outbox, player, seat.profile))
        w.state = copy
        result = { applied: true, tick: w.tick }
      } catch (error) {
        if (error instanceof CommandRejected)
          result = { applied: false, code: error.code, ...(error.reason !== undefined ? { reason: error.reason } : {}) }
        else {
          log.error('onCommand threw in world {world}: {error}', { world: id, error })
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
    },
    mpClock: async ({ world: id }: { world: string }, _ctx: unknown, conn: Conn) => {
      await rebuilt
      return reading(seatedOrThrow(id, conn).w)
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
            for (const seat of w.seats.values()) clearTimeout(seat.grace)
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
    },
  }
}
