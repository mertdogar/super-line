import * as z from 'zod'
import { defineContractPlugin } from '@super-line/core'
import type { ContractPlugin, InferIn, InferOut, Schema } from '@super-line/core'
import type { StatePatch } from './patch.js'
import { hostSchema, isJson } from './schema.js'

export type { ArrayPatch, StatePatch } from './patch.js'
export type { FastPathClient, FastPathLink, FastPathServer, FastPathServerLink } from './fast.js'

export type PlayerId = string
export type EntityId = string

export interface WorldContext<Msg> {
  readonly tick: number
  readonly now: number
  readonly players: readonly PlayerId[]
  readonly predicting: boolean
  send(to: PlayerId, message: Msg): void
  broadcast(message: Msg): void
}
export interface PlayerContext<Msg, Profile> extends WorldContext<Msg> {
  readonly player: PlayerId
  readonly profile: Profile
}
export interface TickContext<Msg> extends WorldContext<Msg> {
  readonly dt: number
}

export class CommandRejected extends Error {
  readonly code: string
  readonly reason?: string
  constructor(code: string, reason?: string) {
    super(reason ?? code)
    this.name = 'CommandRejected'
    this.code = code
    if (reason !== undefined) this.reason = reason
  }
}

/** Refuse the command being handled: the world's state is restored and the sender gets `{ applied: false, code, reason }`. */
export function reject(code: string, reason?: string): never {
  throw new CommandRejected(code, reason)
}

export interface WorldDefinition<S extends Schema, C extends Schema, M extends Schema, P extends Schema, E> {
  state: S
  command: C
  message?: M
  profile?: P
  tickRate?: number
  sendRate?: number
  maxPlayers: number
  initialState(): InferOut<S>
  onJoin?(state: InferOut<S>, ctx: PlayerContext<InferOut<M>, InferOut<P>>): void
  onLeave?(state: InferOut<S>, ctx: PlayerContext<InferOut<M>, InferOut<P>>): void
  onCommand(state: InferOut<S>, command: InferOut<C>, ctx: PlayerContext<InferOut<M>, InferOut<P>>): void
  onTick?(state: InferOut<S>, ctx: TickContext<InferOut<M>>): void
  /**
   * Whether a command may travel on the fast path, when both halves have one. A fast command is resent until a frame
   * acknowledges it, handled once, and never answered: a rejection is not reported. Default: no command is fast.
   */
  fast?(command: InferOut<C>): boolean
  predict?(state: InferOut<S>, ctx: TickContext<InferOut<M>>): void
  entity?(state: InferOut<S>, id: EntityId): E | undefined
  lerp?(from: E, to: E, alpha: number): E
}

// oxlint-disable-next-line no-explicit-any -- the entity type is free per world; `any` keeps every world assignable
export type AnyWorld = WorldDefinition<Schema, Schema, Schema, Schema, any>

export type StateOf<W extends AnyWorld> = InferOut<W['state']>
export type CommandOf<W extends AnyWorld> = InferIn<W['command']>
export type MessageOf<W extends AnyWorld> =
  NonNullable<W['message']> extends Schema ? InferOut<NonNullable<W['message']>> : never
export type ProfileOf<W extends AnyWorld> =
  NonNullable<W['profile']> extends Schema ? InferIn<NonNullable<W['profile']>> : undefined
export type EntityOf<W extends AnyWorld> = W extends WorldDefinition<Schema, Schema, Schema, Schema, infer E> ? E : never

/** Declare a game. Checks the numbers and that `initialState()` is plain JSON, throwing a `TypeError` otherwise. */
export function defineWorld<
  S extends Schema,
  C extends Schema,
  M extends Schema = Schema<never>,
  P extends Schema = Schema<undefined>,
  E = never,
>(world: WorldDefinition<S, C, M, P, E>): WorldDefinition<S, C, M, P, E> {
  const { maxPlayers, tickRate, sendRate } = world
  if (!Number.isFinite(maxPlayers) || maxPlayers <= 0) throw new TypeError('maxPlayers must be a positive number')
  if (tickRate !== undefined && !(tickRate > 0 && tickRate <= 60))
    throw new TypeError('tickRate must be greater than 0 and at most 60')
  if (tickRate !== undefined && sendRate !== undefined && !(sendRate > 0 && sendRate <= tickRate))
    throw new TypeError('sendRate must be positive and at most tickRate')
  if (!isJson(world.initialState())) throw new TypeError('initialState() must return plain JSON')
  return world
}

/**
 * What became of a command. `applied: true` and `applied: false` are the world's answer, sent back over the connection.
 * `handled: true` settles a fast command: a frame showed the world consumed it, but not whether it applied or rejected
 * it. Narrow on `applied` or `handled`; each variant leaves the other key undefined.
 */
export type CommandResult =
  | { applied: true; tick: number; handled?: undefined }
  | { applied: false; code: string; reason?: string; handled?: undefined }
  | { handled: true; tick: number; applied?: undefined }

/** The world's answer to a command sent over the connection. */
export type CommandAnswer = Exclude<CommandResult, { handled: true }>

export interface StateFrame<State> {
  world: string
  tick: number
  ms?: number
  epoch?: string
  /**
   * The highest command seq the world handled, by seat: every seat's in a frame from the connection, only the
   * receiving seat's own in a frame that came over the fast path.
   */
  acks: Record<PlayerId, number>
  /** The world's frame counter, present when the server sends patch frames. */
  n?: number
  state: State
}

/** A state frame of a world whose server sends patch frames: what changed since frame `n - 1`. */
export type PatchFrame = Omit<StateFrame<never>, 'state' | 'n'> & { n: number; patch: StatePatch }

/** A world's own numbers, measured on the server when the kit runs with `stats: true`. */
export interface WorldServerStats {
  /** Duration of the latest tick (`onTick` and the messages it sent), ms. */
  tickMsLast: number
  /** Mean tick duration over the last completed one-second window, ms. */
  tickMsMean: number
  /** Longest tick over the last completed one-second window, ms. */
  tickMsMax: number
  /** Ticks run in the last completed one-second window, per second. */
  ticksPerSecond: number
  /** Catch-up ticks skipped since the world loaded, because the loop fell more than 5 ticks behind. */
  ticksDropped: number
  /** Encoded size of the state frame the latest send put on connections, bytes (0 if it put none there). */
  frameBytes: number
  /** State frames sent over connections since the world loaded: one per send, however many connections got it. */
  framesSent: number
  /** Seats held by a connection. */
  seated: number
  /** Seats held for a dropped player. */
  away: number
  /** Duration of the latest save, ms. */
  saveMs: number
  /** Seats whose frames go over the fast path, when the kit has one. */
  fastSeats?: number
  /** Times a seat's frames went back from the fast path to its connection, when the kit has one. */
  fastFallbacks?: number
  /** Mean size of the fast-path frames of the latest send, bytes (0 if it sent none), when the kit has a fast path. */
  fastFrameBytes?: number
  /** Fast-path frames sent since the world loaded, one per seat per send, when the kit has a fast path. */
  fastFramesSent?: number
  /**
   * Fast-path frames larger than the seat's link carries, since the world loaded, when the kit has a fast path. Each
   * went to that seat's connection whole instead.
   */
  fastFramesTooLarge?: number
}

export interface ClockReading {
  tick: number
  ms?: number
  epoch?: string
  /** Present only when the server kit runs with `stats: true`. */
  stats?: WorldServerStats
}

export type SeatChange = 'joined' | 'left' | 'dropped' | 'resumed'
export type WorldClosedReason = 'deleted' | 'replaced' | 'lost' | 'removed'

export interface WorldRow {
  id: string
  state: unknown
  tick: number
  seats: { player: PlayerId; profile: unknown }[]
  updatedAt: number
}

export interface JoinResult<State> {
  seat: PlayerId
  tickRate: number
  sendRate: number
  maxPlayers: number
  frame: StateFrame<State>
}

export interface MultiplayerSurface<W extends AnyWorld> {
  clientToServer: {
    mpJoin: { input: Schema<{ world: string }>; output: Schema<JoinResult<StateOf<W>>> }
    mpLeave: { input: Schema<{ world: string }>; output: Schema<Record<string, never>> }
    mpCommand: {
      input: Schema<
        { world: string; seq: number; command: InferIn<W['command']>; before?: [number, InferIn<W['command']>][] },
        { world: string; seq: number; command: InferOut<W['command']>; before?: [number, InferOut<W['command']>][] }
      >
      output: Schema<CommandAnswer>
    }
    mpClock: { input: Schema<{ world: string }>; output: Schema<ClockReading> }
    mpFast: { input: Schema<{ world: string; link: number; signal: unknown }>; output: Schema<unknown> }
  }
  serverToClient: {
    'mp.state': { payload: Schema<StateFrame<StateOf<W>> | PatchFrame> }
    'mp.message': { payload: Schema<{ world: string; message: MessageOf<W> }> }
    'mp.seat': { payload: Schema<{ world: string; player: PlayerId; change: SeatChange }> }
    'mp.closed': { payload: Schema<{ world: string; reason: WorldClosedReason; detail?: string }> }
  }
}

export interface MultiplayerFragment<W extends AnyWorld> {
  shared: MultiplayerSurface<W>
  collections: { mpWorlds: { schema: Schema<WorldRow>; key: 'id' } }
}

export type MultiplayerContract<W extends AnyWorld> = ContractPlugin<MultiplayerFragment<W>> & { readonly world: W }

export const WORLDS_COLLECTION = 'mpWorlds'

const worldId = z.string().min(1).max(128)
const player = z.string().min(1).max(256)
const tick = z.number().int().min(0)

const rowSchema = z.strictObject({
  id: worldId,
  state: z.unknown(),
  tick,
  seats: z.array(z.strictObject({ player, profile: z.unknown() })),
  updatedAt: z.number(),
})

const element: z.ZodType = z.lazy(() =>
  z.union([patchSchema, z.tuple([z.unknown()]), z.tuple([z.record(z.string(), element), z.number().int().min(0)])]),
)
const patchSchema: z.ZodType<StatePatch> = z.record(z.string(), z.union([element, z.literal(0)])) as z.ZodType<StatePatch>

const surfaceOf = (world: AnyWorld) => {
  const head = {
    world: worldId,
    tick,
    ms: z.number().int().min(0).optional(),
    epoch: z.string().max(64).optional(),
    acks: z.record(player, z.number().int().min(0)),
  }
  const count = z.number().int().min(0)
  const seq = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  const frame = z.strictObject({ ...head, n: count.optional(), state: hostSchema(world.state) })
  const rate = z.number().min(0)
  const n = z.number().min(0)
  const stats = z.strictObject({
    tickMsLast: n,
    tickMsMean: n,
    tickMsMax: n,
    ticksPerSecond: n,
    ticksDropped: n,
    frameBytes: n,
    framesSent: n,
    seated: n,
    away: n,
    saveMs: n,
    fastSeats: n.optional(),
    fastFallbacks: n.optional(),
    fastFrameBytes: n.optional(),
    fastFramesSent: n.optional(),
    fastFramesTooLarge: n.optional(),
  })
  return {
    clientToServer: {
      mpJoin: {
        input: z.strictObject({ world: worldId }),
        output: z.strictObject({ seat: player, tickRate: rate, sendRate: rate, maxPlayers: z.number(), frame }),
      },
      mpLeave: { input: z.strictObject({ world: worldId }), output: z.strictObject({}) },
      mpCommand: {
        input: z.strictObject({
          world: worldId,
          seq,
          command: hostSchema(world.command),
          before: z.array(z.tuple([seq, hostSchema(world.command)])).max(64).optional(),
        }),
        output: z.union([
          z.strictObject({ applied: z.literal(true), tick }),
          z.strictObject({ applied: z.literal(false), code: z.string(), reason: z.string().optional() }),
        ]),
      },
      mpClock: {
        input: z.strictObject({ world: worldId }),
        output: z.strictObject({ tick, ms: z.number().optional(), epoch: z.string().optional(), stats: stats.optional() }),
      },
      mpFast: {
        input: z.strictObject({
          world: worldId,
          link: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
          signal: z.unknown(),
        }),
        output: z.unknown(),
      },
    },
    serverToClient: {
      'mp.state': { payload: z.union([frame, z.strictObject({ ...head, n: count, patch: patchSchema })]) },
      'mp.message': {
        payload: z.strictObject({ world: worldId, message: world.message ? hostSchema(world.message) : z.never() }),
      },
      'mp.seat': {
        payload: z.strictObject({
          world: worldId,
          player,
          change: z.enum(['joined', 'left', 'dropped', 'resumed']),
        }),
      },
      'mp.closed': {
        payload: z.strictObject({
          world: worldId,
          reason: z.enum(['deleted', 'replaced', 'lost', 'removed']),
          detail: z.string().optional(),
        }),
      },
    },
  }
}

/**
 * The contract-time half of the multiplayer plugin for one game. Pass it in `defineContract({ plugins })`;
 * the server kit and the client wrapper read the game from its `world`.
 */
export function multiplayerContract<W extends AnyWorld>(world: W): MultiplayerContract<W> {
  const fragment = {
    shared: surfaceOf(world),
    collections: { [WORLDS_COLLECTION]: { schema: rowSchema, key: 'id' } },
  } as unknown as MultiplayerFragment<W>
  return Object.assign(defineContractPlugin('multiplayer', fragment), { world })
}
