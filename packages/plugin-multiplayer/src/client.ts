import { getLogger } from '@logtape/logtape'
import { SuperLineError } from '@super-line/core'
import type { Contract, RoleOf } from '@super-line/core'
import type { SuperLineClient } from '@super-line/client'
import { BufferedInterpolator, Glide } from './client/buffered.js'
import { localNow, ServerClock } from './client/clock.js'
import { Predictor } from './client/predict.js'
import type {
  AnyWorld,
  CommandOf,
  CommandResult,
  EntityId,
  EntityOf,
  JoinResult,
  MessageOf,
  PlayerId,
  SeatChange,
  StateFrame,
  StateOf,
  WorldClosedReason,
} from './index.js'

const log = getLogger(['super-line', 'plugin-multiplayer', 'client'])

type Timer = ReturnType<typeof setTimeout>

/** Why a world handle closed: the server's reason, `left` after `leave()`, `disconnected` when a re-join failed. */
export type WorldCloseReason = WorldClosedReason | 'left' | 'disconnected'

export interface WorldEvents<W extends AnyWorld> {
  frame: StateFrame<StateOf<W>>
  message: MessageOf<W>
  seat: { player: PlayerId; change: SeatChange }
  rejected: { seq: number; code: string; reason?: string }
  closed: { reason: WorldCloseReason }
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
  /** How often a world that ticks is pinged for a clock reading, which also keeps it awake (default 5000). */
  clockEveryMs?: number
}

interface Dyn {
  mpJoin(i: { world: string }): Promise<JoinResult<unknown>>
  mpLeave(i: { world: string }): Promise<unknown>
  mpCommand(i: { world: string; seq: number; command: unknown }): Promise<CommandResult>
  mpClock(i: { world: string }): Promise<{ tick: number; ms?: number; epoch?: string }>
  on(event: string, handler: (data: never) => void): () => void
  onReconnect(cb: () => void): () => void
  readonly connected: boolean
}

interface Queued {
  command: unknown
  resolve(result: CommandResult): void
  reject(error: unknown): void
}

interface Handle {
  readonly world: World<AnyWorld>
  frame(f: StateFrame<unknown>): void
  emit(type: keyof WorldEvents<AnyWorld>, event: unknown): void
  rejoin(): void
  close(reason: WorldCloseReason): void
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
  let nextSeq = 0
  let detached = false

  const open = (id: string, first: JoinResult<unknown>, sentAt: number): Handle => {
    const clock = new ServerClock()
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    let joined = first
    let latest = first.frame
    let closed: WorldCloseReason | undefined
    let queued: Queued | undefined
    let flushTimer: Timer | undefined
    let pingTimer: Timer | undefined
    let pinging = false

    const emit = (type: string, event: unknown): void => {
      for (const fn of listeners.get(type) ?? []) {
        try {
          fn(event)
        } catch (error) {
          log.error('a {type} listener threw in world {world}: {error}', { type, world: id, error })
        }
      }
    }

    const adopt = (j: JoinResult<unknown>, sent: number): void => {
      const now = localNow()
      joined = j
      latest = j.frame
      clock.roundTrip(now - sent)
      clock.reading(j.frame.tick, j.tickRate, j.frame.ms, j.frame.epoch, now)
      buffer.update(j.frame.state, j.frame.tick, now)
    }

    const dispatch = (command: unknown): Promise<CommandResult> => {
      if (closed) return Promise.reject(new SuperLineError('NOT_SEATED', `Not seated in world '${id}'`))
      if (!dyn.connected) return Promise.reject(new SuperLineError('DISCONNECTED', 'Not connected'))
      const seq = ++nextSeq
      predictor.sent(seq, command)
      return dyn.mpCommand({ world: id, seq, command }).then(
        (result) => {
          if (!result.applied) {
            predictor.settle(seq)
            emit('rejected', { seq, code: result.code, ...(result.reason !== undefined ? { reason: result.reason } : {}) })
          }
          return result
        },
        (error: unknown) => {
          predictor.settle(seq)
          throw error
        },
      )
    }

    const untilNextTick = (): number => {
      const msPerTick = 1000 / joined.tickRate
      const t = clock.tick()
      return t === undefined ? msPerTick : (Math.floor(t) + 1 - t) * msPerTick
    }

    const flush = (): void => {
      flushTimer = undefined
      const q = queued
      queued = undefined
      if (q) dispatch(q.command).then(q.resolve, q.reject)
    }

    const ping = (): void => {
      pingTimer = setTimeout(ping, clockEveryMs)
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
      send(command) {
        if (closed || !joined.tickRate) return dispatch(command)
        return new Promise<CommandResult>((resolve, reject) => {
          queued?.resolve({ applied: false, code: 'SUPERSEDED' })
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

    const handle: Handle = {
      world,
      emit,
      frame(f) {
        if (closed) return
        latest = f
        const now = localNow()
        if (f.epoch !== clock.epoch) clock.reading(f.tick, joined.tickRate, f.ms, f.epoch, now)
        predictor.shown(f.acks[joined.seat])
        buffer.update(f.state, f.tick, now)
        emit('frame', f)
      },
      rejoin() {
        if (closed) return
        clock.reset()
        predictor.reconnected()
        const sent = localNow()
        dyn.mpJoin({ world: id }).then(
          (j) => {
            if (closed) return
            adopt(j, sent)
            emit('frame', latest)
          },
          (error: unknown) => {
            if (failedWith(error, 'DISCONNECTED')) return
            log.warn('re-joining world {world} failed: {error}', { world: id, error })
            handle.close('disconnected')
          },
        )
      },
      close(reason) {
        if (closed) return
        closed = reason
        handles.delete(id)
        clearTimeout(flushTimer)
        clearTimeout(pingTimer)
        flushTimer = pingTimer = undefined
        const q = queued
        queued = undefined
        q?.reject(new SuperLineError('NOT_SEATED', `Not seated in world '${id}'`))
        predictor.clear()
        buffer.clear()
        glide.clear()
        emit('closed', { reason })
      },
    }

    const predictor = new Predictor(game, world)
    const buffer = new BufferedInterpolator(game, world)
    const glide = new Glide<unknown>((a, b, t) => (game.lerp ? game.lerp(a, b, t) : b), 1000 / (first.tickRate || 1))
    let glidedFrom: unknown

    adopt(first, sentAt)
    if (first.tickRate > 0) pingTimer = setTimeout(ping, clockEveryMs)
    return handle
  }

  const offs = [
    dyn.on('mp.state', (f: StateFrame<unknown>) => handles.get(f.world)?.frame(f)),
    dyn.on('mp.message', (e: { world: string; message: unknown }) => handles.get(e.world)?.emit('message', e.message)),
    dyn.on('mp.seat', (e: { world: string; player: PlayerId; change: SeatChange }) =>
      handles.get(e.world)?.emit('seat', { player: e.player, change: e.change }),
    ),
    dyn.on('mp.closed', (e: { world: string; reason: WorldClosedReason }) => handles.get(e.world)?.close(e.reason)),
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
      const sent = localNow()
      const p = dyn
        .mpJoin({ world })
        .then((j) => {
          if (detached) {
            void dyn.mpLeave({ world }).catch(() => {})
            throw new SuperLineError('DISCONNECTED', 'Multiplayer client closed')
          }
          const h = open(world, j, sent)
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
