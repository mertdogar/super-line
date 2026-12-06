import { getLogger } from '@logtape/logtape'
import { SuperLineError } from '@super-line/core'
import { encodedBytes } from './bytes.js'
import type { Contract, RoleOf } from '@super-line/core'
import type { SuperLineClient } from '@super-line/client'
import { BufferedInterpolator, Glide } from './client/buffered.js'
import { localNow, ServerClock } from './client/clock.js'
import { Predictor } from './client/predict.js'
import { decodeFrame, encode, encodePacket } from './fast.js'
import type { FastPathClient, FastPathLink } from './fast.js'
import { applyPatch } from './patch.js'
import type { StatePatch } from './patch.js'
import type {
  AnyWorld,
  ClockReading,
  CommandOf,
  CommandAnswer,
  CommandResult,
  EntityId,
  EntityOf,
  JoinResult,
  MessageOf,
  PatchFrame,
  PlayerId,
  SeatChange,
  StateFrame,
  StateOf,
  WorldClosedReason,
  WorldServerStats,
} from './index.js'

export type { WorldServerStats } from './index.js'
export type { FastPathClient, FastPathLink } from './fast.js'

const log = getLogger(['super-line', 'plugin-multiplayer', 'client'])

type Timer = ReturnType<typeof setTimeout>

/** How many recent states a handle keeps for the server to patch against. */
const HELD = 64
/** The most unconfirmed fast commands one packet carries. */
const PACKET_COMMANDS = 32
/** The most unconfirmed fast commands a command on the connection carries ahead of itself. */
const MAX_BEFORE = 64
/** How long a fast path may take to come up before it is given up. */
const OPEN_TIMEOUT_MS = 10_000

/** Why a world handle closed: the server's reason, `left` after `leave()`, `disconnected` when a re-join failed. */
export type WorldCloseReason = WorldClosedReason | 'left' | 'disconnected'

export interface WorldEvents<W extends AnyWorld> {
  frame: StateFrame<StateOf<W>>
  message: MessageOf<W>
  seat: { player: PlayerId; change: SeatChange }
  rejected: { seq: number; code: string; reason?: string }
  /** `detail` is the server's reason for a `removed` seat. */
  closed: { reason: WorldCloseReason; detail?: string }
}

/** What a world handle measures, read with `world.stats()`. Durations are local milliseconds. */
export interface WorldStats {
  /** Smoothed round trip of the clock requests, ms. Undefined until one has come back, and in a world with no tick. */
  rttMs: number | undefined
  /** How far clock readings land from the client's estimate of the server clock, smoothed, ms. Lower is steadier. */
  clockErrorMs: number | undefined
  /** How far behind the estimated server tick other entities are drawn, in ticks. */
  renderDelayTicks: number
  /** The same delay, ms. */
  renderDelayMs: number
  /** How late state frames arrive against the estimated server clock, smoothed, ms. */
  latenessMs: number | undefined
  /** How much that lateness varies, smoothed, ms. */
  jitterMs: number
  /** How many ticks after it is sent a command first shows: how far ahead of the server's clock the prediction runs. */
  predictionLeadTicks: number
  /** State frames received per second, over about the last second. */
  framesPerSecond: number
  /**
   * Size of the latest state frame on the wire, bytes: as the default JSON serializer sends it over the connection, or
   * as it came on the fast path.
   */
  frameBytes: number
  /** Time since the latest state frame arrived, ms. */
  msSinceFrame: number
  /** Commands sent and not yet shown in a frame, rejected or failed. */
  pendingCommands: number
  commandsSent: number
  commandsApplied: number
  /** Fast commands a frame acknowledged, applied or rejected: the fast path does not say which. */
  commandsHandled: number
  commandsRejected: number
  /** Commands replaced by a newer `send` before they left. */
  commandsSuperseded: number
  /**
   * How far the latest frame moved this player's predicted entity, as the straight-line distance over the numeric
   * fields `entity` returns. It compares the last prediction made from the previous frame (normally the one just
   * drawn) with the first made from the new one, worked out on this read; a frame arriving computes nothing. Keeps
   * its last value when nothing predicted between two frames; undefined without `entity` or before a comparison.
   */
  correction: number | undefined
  /** The server's numbers from the latest clock reply, when the server runs with `stats: true`. */
  server: WorldServerStats | undefined
  /** Whether state frames are arriving over the fast path. */
  fastPath: boolean
  /** Fast-path frames that never arrived, counted from gaps in the frame numbers. */
  fastFramesLost: number
  /** Times the frames went back from the fast path to the connection. */
  fastFallbacks: number
  /** Packets that left unconfirmed fast commands for later ones to fit the link's `maxBytes`. */
  fastPacketsTrimmed: number
  /** Fast commands sent over the connection because a packet with only them would not fit the link's `maxBytes`. */
  fastCommandsTooLarge: number
}

export interface World<W extends AnyWorld> {
  readonly id: string
  readonly seat: PlayerId
  readonly tickRate: number
  readonly sendRate: number
  readonly maxPlayers: number
  /** The tick of the latest server state. */
  readonly tick: number
  /** The latest server state. */
  readonly state: StateOf<W>
  /**
   * The latest server state with this player's unconfirmed commands re-applied through the world's own `onCommand`,
   * and in a world that ticks, `predict ?? onTick` run forward to the tick a command sent now would first show at.
   * Read it every frame; it is remade only when a frame, a command or the tick changes it.
   */
  readonly predicted: StateOf<W>
  /**
   * The entity to draw for `id` now, through the world's `entity` and `lerp`. Your own seat's entity comes from
   * `predicted`, glided over one tick so a correction bends instead of jumping; everyone else's is drawn a little
   * in the past from the states of the ticks they belong to. Undefined without `entity` or when the state lacks it.
   */
  at(id: EntityId): EntityOf<W> | undefined
  /** Set once the handle is closed; a closed handle stays closed. */
  readonly closed: WorldCloseReason | undefined
  /** Plain numbers about this handle's network and prediction, cheap enough to read every render frame. */
  stats(): WorldStats
  /** The estimated fractional tick the server is on now; undefined until a clock reading arrives. */
  serverTick(now?: number): number | undefined
  /**
   * Send a command. In a ticking world at most one goes out per tick: a newer `send` before the next tick resolves
   * the queued one `{ applied: false, code: 'SUPERSEDED' }`. Rejects `NOT_SEATED` on a closed handle and
   * `DISCONNECTED` while the connection is down.
   */
  send(command: CommandOf<W>): Promise<CommandResult>
  on<K extends keyof WorldEvents<W>>(type: K, listener: (event: WorldEvents<W>[K]) => void): () => void
  leave(): Promise<void>
}

export interface MultiplayerClient<W extends AnyWorld> {
  /** Take a seat in `world`. Joining a world already joined returns the same handle. */
  join(world: string): Promise<World<W>>
  /** Close every handle with `disconnected` and detach from the client (NOT the underlying super-line client). */
  close(): void
}

export interface MultiplayerClientOptions {
  /**
   * How often a world that ticks is pinged for a clock reading, which also keeps it awake (default 5000). Set it to
   * 1000 to refresh the server's numbers in `stats()` about once a second.
   */
  clockEveryMs?: number
  /**
   * A second, lossy route to the world for state frames and fast commands, used in a world that ticks when the server
   * has one too. If it fails the world keeps playing over the connection and it is opened again later.
   */
  fastPath?: FastPathClient
}

interface Dyn {
  mpJoin(i: { world: string }): Promise<JoinResult<unknown>>
  mpLeave(i: { world: string }): Promise<unknown>
  mpCommand(i: { world: string; seq: number; command: unknown; before?: [number, unknown][] }): Promise<CommandAnswer>
  mpClock(i: { world: string }): Promise<ClockReading>
  mpFast(i: { world: string; link: number; signal: unknown }): Promise<unknown>
  on(event: string, handler: (data: never) => void): () => void
  onReconnect(cb: () => void): () => void
  readonly connected: boolean
}

interface Queued {
  command: unknown
  resolve(result: CommandResult): void
  reject(error: unknown): void
}

interface Link {
  id: number
  path?: FastPathLink
  up: boolean
}

interface FastCommand {
  seq: number
  command: unknown
  resolve(result: CommandResult): void
}

interface Handle {
  readonly world: World<AnyWorld>
  frame(f: StateFrame<unknown> | PatchFrame): void
  emit(type: keyof WorldEvents<AnyWorld>, event: unknown): void
  rejoin(): void
  close(reason: WorldCloseReason, detail?: string): void
}

const distance = (a: unknown, b: unknown): number | undefined => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b)
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return undefined
  let sum = 0
  let found = false
  for (const key in a) {
    const x = (a as Record<string, unknown>)[key]
    const y = (b as Record<string, unknown>)[key]
    if (typeof x !== 'number' || typeof y !== 'number') continue
    found = true
    sum += (x - y) ** 2
  }
  return found ? Math.sqrt(sum) : undefined
}

const failedWith = (err: unknown, ...codes: string[]): boolean =>
  err instanceof SuperLineError && codes.includes(err.code)

/** Wrap one connected client: join worlds of the game in `fragment`, send commands, follow the server's state. */
export function multiplayerClient<C extends Contract, R extends RoleOf<C>, W extends AnyWorld>(
  client: SuperLineClient<C, R>,
  fragment: { readonly world: W },
  opts: MultiplayerClientOptions = {},
): MultiplayerClient<W> {
  const game: AnyWorld = fragment.world
  const dyn = client as unknown as Dyn
  const clockEveryMs = opts.clockEveryMs ?? 5_000
  const handles = new Map<string, Handle>()
  const joining = new Map<string, Promise<World<W>>>()
  const fastPath = opts.fastPath
  let nextSeq = 0
  let nextLink = 0
  let detached = false

  const open = (id: string, first: JoinResult<unknown>): Handle => {
    const clock = new ServerClock()
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    let joined = first
    let latest = first.frame
    let closed: WorldCloseReason | undefined
    let queued: Queued | undefined
    let flushTimer: Timer | undefined
    let pingTimer: Timer | undefined
    let pinging = false
    const count = { sent: 0, applied: 0, handled: 0, rejected: 0, superseded: 0 }
    let server: WorldServerStats | undefined
    let correction: number | undefined
    let correctFrom: unknown
    let frameAt = localNow()
    let wire: StateFrame<unknown> | PatchFrame = first.frame
    let sized: StateFrame<unknown> | PatchFrame | undefined
    let syncing = 0
    let frameBytes = 0
    const rate = { since: frameAt, frames: 0, perSecond: 0 }
    let link: Link | undefined
    let linkTimer: Timer | undefined
    let retryTimer: Timer | undefined
    let retries = 0
    let unsupported = false
    let fastMode = false
    let fastAt = 0
    let fastSeen: number | undefined
    const fastSent: FastCommand[] = []
    const viaConn = new Set<number>()
    const held = new Map<number, unknown>()
    const fast = { lost: 0, fallbacks: 0, trimmed: 0, tooLarge: 0 }

    const hold = (f: StateFrame<unknown>): void => {
      if (!fastPath || f.n === undefined) return
      held.set(f.n, f.state)
      if (held.size > HELD) held.delete(held.keys().next().value!)
    }

    const emit = (type: string, event: unknown): void => {
      for (const fn of listeners.get(type) ?? []) {
        try {
          fn(event)
        } catch (error) {
          log.error('a {type} listener threw in world {world}: {error}', { type, world: id, error })
        }
      }
    }

    const adopt = (j: JoinResult<unknown>): void => {
      const now = localNow()
      joined = j
      latest = wire = j.frame
      nextSeq = Math.max(nextSeq, j.frame.acks[j.seat] ?? 0)
      clock.reading(j.frame.tick, j.tickRate, j.frame.ms, j.frame.epoch, now)
      buffer.update(j.frame.state, j.frame.tick, now)
      hold(j.frame)
    }

    const dispatch = (command: unknown): Promise<CommandResult> => {
      if (closed) return Promise.reject(new SuperLineError('NOT_SEATED', `Not seated in world '${id}'`))
      if (!dyn.connected) return Promise.reject(new SuperLineError('DISCONNECTED', 'Not connected'))
      const seq = ++nextSeq
      predictor.sent(seq, command)
      count.sent++
      if (fastMode && link?.up && fastSent.length < MAX_BEFORE && game.fast?.(command)) {
        if (fits(seq, command))
          return new Promise<CommandResult>((resolve) => {
            fastSent.push({ seq, command, resolve })
            sendPacket()
          })
        fast.tooLarge++
      }
      viaConn.add(seq)
      const before = fastSent.slice(0, MAX_BEFORE).map((c): [number, unknown] => [c.seq, c.command])
      return dyn.mpCommand({ world: id, seq, command, ...(before.length ? { before } : {}) }).then(
        (result) => {
          viaConn.delete(seq)
          if (result.applied) {
            count.applied++
            predictor.applied(seq, result.tick)
          } else {
            count.rejected++
            predictor.settle(seq)
            emit('rejected', { seq, code: result.code, ...(result.reason !== undefined ? { reason: result.reason } : {}) })
          }
          return result
        },
        (error: unknown) => {
          viaConn.delete(seq)
          predictor.settle(seq)
          throw error
        },
      )
    }

    /** Whether a packet carrying only this command fits the link, whatever frame numbers it carries. */
    const fits = (seq: number, command: unknown): boolean => {
      const max = link?.path?.maxBytes
      if (max === undefined) return true
      const most = Number.MAX_SAFE_INTEGER
      return encode({ epoch: latest.epoch!, ack: most, fast: most, commands: [[seq, command]] }).byteLength <= max
    }

    /** The epoch, the newest frame held, and the unconfirmed fast commands up to a command still on the connection. */
    const sendPacket = (): void => {
      const path = link?.path
      if (!link?.up || !path || latest.epoch === undefined) return
      let limit = Number.POSITIVE_INFINITY
      for (const seq of viaConn) limit = Math.min(limit, seq)
      const commands: [number, unknown][] = []
      for (const c of fastSent) {
        if (c.seq > limit || commands.length === PACKET_COMMANDS) break
        commands.push([c.seq, c.command])
      }
      const ack = latest.n !== undefined && held.has(latest.n) ? { ack: latest.n } : {}
      const seen = fastSeen !== undefined ? { fast: fastSeen } : {}
      const packet = encodePacket({ epoch: latest.epoch, ...ack, ...seen, commands }, path.maxBytes)
      if (!packet) return
      if (packet.commands < commands.length) fast.trimmed++
      path.send(packet.data)
    }

    const pulse = (): void => {
      linkTimer = setTimeout(pulse, 1000 / joined.sendRate)
      if (localNow() - frameAt > Math.max(2_000, 3_000 / joined.sendRate)) return dropLink(true)
      sendPacket()
    }

    const giveUp = (): void => {
      for (const c of fastSent.splice(0)) {
        predictor.settle(c.seq)
        c.resolve({ applied: false, code: 'UNCONFIRMED' })
      }
    }

    const leaveFast = (): void => {
      if (!fastMode) return
      fastMode = false
      fast.fallbacks++
      giveUp()
    }

    const dropLink = (retry: boolean): void => {
      const l = link
      if (!l) return
      link = undefined
      fastSeen = undefined
      clearTimeout(linkTimer)
      linkTimer = undefined
      l.path?.close()
      leaveFast()
      if (retry && !closed && !unsupported) retryTimer = setTimeout(openFast, Math.min(30_000, 1_000 * 2 ** retries++))
    }

    const openFast = (): void => {
      retryTimer = undefined
      if (!fastPath || closed || unsupported || link || !(joined.tickRate > 0) || !dyn.connected) return
      const l: Link = { id: ++nextLink, up: false }
      link = l
      linkTimer = setTimeout(() => dropLink(true), OPEN_TIMEOUT_MS)
      const signal = (payload: unknown): Promise<unknown> =>
        dyn.mpFast({ world: id, link: l.id, signal: payload }).catch((error: unknown) => {
          if (failedWith(error, 'NO_FAST_PATH')) unsupported = true
          throw error
        })
      let path: FastPathLink
      try {
        path = fastPath.open(signal, {
          up: () => {
            if (link !== l || l.up) return
            l.up = true
            clearTimeout(linkTimer)
            pulse()
          },
          message: (data) => {
            if (link === l) fastFrame(data)
          },
          down: () => {
            if (link === l) dropLink(true)
          },
        })
      } catch (error) {
        log.warn('opening the fast path of world {world} failed: {error}', { world: id, error })
        return dropLink(true)
      }
      if (link === l) l.path = path
      else path.close()
    }

    const fastFrame = (data: Uint8Array): void => {
      if (closed || syncing) return
      const r = decodeFrame(data)
      if (!r) return
      fastSeen = Math.max(fastSeen ?? 0, r.n)
      if (latest.n !== undefined && r.n <= latest.n) return
      const { base, patch, state, ...head } = r as typeof r & { base?: number; patch?: StatePatch; state?: unknown }
      let next = state
      if (patch) {
        const from = held.get(base!)
        if (from === undefined) return
        next = applyPatch(from, patch)
      }
      if (fastMode && latest.n !== undefined) fast.lost += r.n - latest.n - 1
      fastMode = true
      fastAt = localNow()
      retries = 0
      const f: StateFrame<unknown> = { world: id, ...head, state: next }
      wire = sized = f
      frameBytes = data.byteLength
      accept(f)
    }

    const accept = (f: StateFrame<unknown>): void => {
      const now = localNow()
      const made = predictor.made
      correctFrom = game.entity && joined.tickRate > 0 && made && made.base === latest.state ? made.state : undefined
      if (f.epoch !== latest.epoch) held.clear()
      latest = f
      hold(f)
      if (f.epoch !== clock.epoch) clock.reading(f.tick, joined.tickRate, f.ms, f.epoch, now)
      const acked = f.acks[joined.seat]
      if (acked !== undefined && fastSent.length) {
        const tick = f.tick - Math.max(1, Math.round((joined.tickRate / joined.sendRate + 1) / 2))
        while (fastSent.length && fastSent[0]!.seq <= acked) {
          const c = fastSent.shift()!
          predictor.applied(c.seq, tick)
          count.handled++
          c.resolve({ handled: true, tick })
        }
      }
      predictor.shown(acked)
      buffer.update(f.state, f.tick, now)
      frameAt = now
      rate.frames++
      if (now - rate.since >= 1000) {
        rate.perSecond = (rate.frames * 1000) / (now - rate.since)
        rate.since = now
        rate.frames = 0
      }
      emit('frame', f)
    }

    /**
     * The server's clock half a tick on. Commands leave on its boundaries, so over a short link they reach the server
     * between two ticks, not at the moment one runs, where the tick they land in would be a coin toss.
     */
    const sendTick = (now?: number): number | undefined => {
      const t = clock.tick(now)
      return t === undefined || !(joined.tickRate > 0) ? t : t + 0.5
    }

    const untilNextTick = (): number => {
      const msPerTick = 1000 / joined.tickRate
      const t = sendTick()
      return t === undefined ? msPerTick : Math.ceil((Math.floor(t) + 1 - t) * msPerTick)
    }

    const flush = (): void => {
      flushTimer = undefined
      const q = queued
      queued = undefined
      if (q) dispatch(q.command).then(q.resolve, q.reject)
    }

    const ping = (): void => {
      pingTimer = dyn.connected ? setTimeout(ping, clockEveryMs) : undefined
      if (pinging || !dyn.connected) return
      pinging = true
      const sent = localNow()
      dyn
        .mpClock({ world: id })
        .then((r) => {
          if (closed) return
          const now = localNow()
          clock.roundTrip(now - sent)
          clock.reading(r.tick, joined.tickRate, r.ms, r.epoch, now)
          server = r.stats
        })
        .catch((error: unknown) => {
          if (failedWith(error, 'DISCONNECTED')) clock.reset()
          else log.debug('clock ping failed in world {world}: {error}', { world: id, error })
        })
        .finally(() => {
          pinging = false
        })
    }

    const world: World<AnyWorld> = {
      id,
      get seat() {
        return joined.seat
      },
      get tickRate() {
        return joined.tickRate
      },
      get sendRate() {
        return joined.sendRate
      },
      get maxPlayers() {
        return joined.maxPlayers
      },
      get tick() {
        return latest.tick
      },
      get state() {
        return latest.state
      },
      get closed() {
        return closed
      },
      get predicted() {
        return predictor.predicted()
      },
      at(entityId) {
        if (entityId !== joined.seat || !game.lerp || !(joined.tickRate > 0)) return buffer.at(entityId)
        const now = localNow()
        const state = predictor.predicted(now)
        const own = game.entity?.(state, entityId)
        if (own === undefined) return undefined
        if (state !== glidedFrom) {
          glidedFrom = state
          glide.to(own, now)
        }
        return glide.at(now)
      },
      serverTick: (now) => clock.tick(now),
      stats() {
        const now = localNow()
        if (sized !== wire) {
          sized = wire
          frameBytes = encodedBytes(JSON.stringify({ t: 'evt', e: 'mp.state', d: wire }))
        }
        if (correctFrom !== undefined) {
          const after = predictor.predicted(now)
          correction = distance(game.entity!(correctFrom, joined.seat), game.entity!(after, joined.seat))
          correctFrom = undefined
        }
        const elapsed = now - rate.since
        const msPerTick = joined.tickRate > 0 ? 1000 / joined.tickRate : 0
        const ticking = msPerTick > 0
        const lateness = buffer.lateness
        return {
          rttMs: clock.rtt,
          clockErrorMs: clock.error,
          renderDelayTicks: ticking ? buffer.delay : 0,
          renderDelayMs: ticking ? buffer.delay * msPerTick : 0,
          latenessMs: lateness === undefined ? undefined : lateness * msPerTick,
          jitterMs: buffer.jitter * msPerTick,
          predictionLeadTicks: ticking ? predictor.lead : 0,
          framesPerSecond: elapsed >= 2000 ? (rate.frames * 1000) / elapsed : rate.perSecond,
          frameBytes,
          msSinceFrame: now - frameAt,
          pendingCommands: predictor.pendingCount,
          commandsSent: count.sent,
          commandsApplied: count.applied,
          commandsHandled: count.handled,
          commandsRejected: count.rejected,
          commandsSuperseded: count.superseded,
          correction,
          server,
          fastPath: fastMode,
          fastFramesLost: fast.lost,
          fastFallbacks: fast.fallbacks,
          fastPacketsTrimmed: fast.trimmed,
          fastCommandsTooLarge: fast.tooLarge,
        }
      },
      send(command) {
        if (closed || !joined.tickRate) return dispatch(command)
        return new Promise<CommandResult>((resolve, reject) => {
          if (queued) {
            count.superseded++
            queued.resolve({ applied: false, code: 'SUPERSEDED' })
          }
          queued = { command, resolve, reject }
          flushTimer ??= setTimeout(flush, untilNextTick())
        })
      },
      on(type, listener) {
        let set = listeners.get(type)
        if (!set) listeners.set(type, (set = new Set()))
        const fn = listener as (event: unknown) => void
        set.add(fn)
        return () => void set.delete(fn)
      },
      async leave() {
        if (closed) return
        handle.close('left')
        await dyn.mpLeave({ world: id }).catch((error: unknown) => {
          if (!failedWith(error, 'NOT_SEATED', 'DISCONNECTED')) throw error
        })
      },
    }

    const sync = (): void => {
      syncing++
      dyn.mpJoin({ world: id }).then(
        (j) => {
          syncing--
          if (closed) return
          adopt(j)
          emit('frame', latest)
          openFast()
        },
        (error: unknown) => {
          syncing--
          if (failedWith(error, 'DISCONNECTED')) return
          log.warn('re-joining world {world} failed: {error}', { world: id, error })
          handle.close('disconnected')
        },
      )
    }

    const handle: Handle = {
      world,
      emit,
      frame(received) {
        if (closed) return
        let f: StateFrame<unknown>
        if ('patch' in received) {
          if (syncing || received.n <= (latest.n ?? -1)) return
          if (received.n !== latest.n! + 1) return sync()
          const { patch, ...rest } = received
          f = { ...rest, state: applyPatch(latest.state, patch) }
        } else if (
          fastPath &&
          received.n !== undefined &&
          received.epoch === latest.epoch &&
          received.n <= (latest.n ?? -1)
        )
          return
        else f = received
        wire = received
        accept(f)
        if (localNow() - fastAt > 3_000 / joined.sendRate) leaveFast()
      },
      rejoin() {
        if (closed) return
        clock.reset()
        if (pingTimer === undefined && joined.tickRate > 0) ping()
        predictor.reconnected()
        dropLink(false)
        clearTimeout(retryTimer)
        retries = 0
        held.clear()
        sync()
      },
      close(reason, detail) {
        if (closed) return
        closed = reason
        handles.delete(id)
        clearTimeout(flushTimer)
        clearTimeout(pingTimer)
        flushTimer = pingTimer = undefined
        dropLink(false)
        clearTimeout(retryTimer)
        const q = queued
        queued = undefined
        q?.reject(new SuperLineError('NOT_SEATED', `Not seated in world '${id}'`))
        predictor.clear()
        buffer.clear()
        glide.clear()
        emit('closed', detail === undefined ? { reason } : { reason, detail })
      },
    }

    const predictor = new Predictor(game, Object.create(world, { serverTick: { value: sendTick } }) as World<AnyWorld>)
    const buffer = new BufferedInterpolator(game, world)
    const glide = new Glide<unknown>((a, b, t) => (game.lerp ? game.lerp(a, b, t) : b), 1000 / (first.tickRate || 1))
    let glidedFrom: unknown

    adopt(first)
    if (first.tickRate > 0) ping()
    openFast()
    return handle
  }

  const offs = [
    dyn.on('mp.state', (f: StateFrame<unknown> | PatchFrame) => handles.get(f.world)?.frame(f)),
    dyn.on('mp.message', (e: { world: string; message: unknown }) => handles.get(e.world)?.emit('message', e.message)),
    dyn.on('mp.seat', (e: { world: string; player: PlayerId; change: SeatChange }) =>
      handles.get(e.world)?.emit('seat', { player: e.player, change: e.change }),
    ),
    dyn.on('mp.closed', (e: { world: string; reason: WorldClosedReason; detail?: string }) =>
      handles.get(e.world)?.close(e.reason, e.detail),
    ),
    dyn.onReconnect(() => {
      for (const h of handles.values()) h.rejoin()
    }),
  ]

  return {
    join(world) {
      if (detached) return Promise.reject(new SuperLineError('DISCONNECTED', 'Multiplayer client closed'))
      const held = handles.get(world)
      if (held) return Promise.resolve(held.world as World<W>)
      const inFlight = joining.get(world)
      if (inFlight) return inFlight
      const p = dyn
        .mpJoin({ world })
        .then((j) => {
          if (detached) {
            void dyn.mpLeave({ world }).catch(() => {})
            throw new SuperLineError('DISCONNECTED', 'Multiplayer client closed')
          }
          const h = open(world, j)
          handles.set(world, h)
          return h.world as World<W>
        })
        .finally(() => joining.delete(world))
      joining.set(world, p)
      return p
    },
    close() {
      detached = true
      for (const off of offs.splice(0)) off()
      for (const h of handles.values()) h.close('disconnected')
    },
  }
}
