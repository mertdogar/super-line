import type { ConnDescriptor, Contract, ContractPlugin, InferIn, InferOut, RoleOf, Schema } from '@super-line/core'
import type { SuperLinePlugin } from '@super-line/server'
import type { SuperLineClient } from '@super-line/client'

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

export declare class CommandRejected extends Error {
  readonly code: string
  constructor(code: string, message?: string)
}
export declare function reject(code: string, message?: string): never

export interface WorldDefinition<
  S extends Schema,
  C extends Schema,
  M extends Schema,
  P extends Schema,
  E,
> {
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
  entity?(state: InferOut<S>, id: EntityId): E | undefined
  lerp?(from: E, to: E, alpha: number): E
}

export type AnyWorld = WorldDefinition<Schema, Schema, Schema, Schema, any>

export type StateOf<W extends AnyWorld> = InferOut<W['state']>
export type CommandOf<W extends AnyWorld> = InferIn<W['command']>
export type MessageOf<W extends AnyWorld> = NonNullable<W['message']> extends Schema ? InferOut<NonNullable<W['message']>> : never
export type ProfileOf<W extends AnyWorld> = NonNullable<W['profile']> extends Schema ? InferIn<NonNullable<W['profile']>> : undefined
export type EntityOf<W extends AnyWorld> = W extends WorldDefinition<Schema, Schema, Schema, Schema, infer E> ? E : never

export declare function defineWorld<
  S extends Schema,
  C extends Schema,
  M extends Schema = Schema<never>,
  P extends Schema = Schema<undefined>,
  E = never,
>(world: WorldDefinition<S, C, M, P, E>): WorldDefinition<S, C, M, P, E>

export type CommandResult = { applied: true; tick: number } | { applied: false; code: string; reason?: string }

export interface StateFrame<State> {
  world: string
  tick: number
  serverTime: number
  acks: Record<PlayerId, number>
  state: State
}

export type SeatChange = 'joined' | 'left' | 'dropped' | 'resumed'
export type WorldClosedReason = 'deleted' | 'replaced' | 'kicked'

export interface WorldRow {
  id: string
  state: unknown
  tick: number
  seats: string[]
  updatedAt: number
}

export interface MultiplayerSurface<W extends AnyWorld> {
  clientToServer: {
    mpJoin: {
      input: Schema<{ world: string }>
      output: Schema<{ seat: PlayerId; tickRate: number; sendRate: number; frame: StateFrame<StateOf<W>> }>
    }
    mpLeave: { input: Schema<{ world: string }>; output: Schema<{}> }
    mpCommand: {
      input: Schema<
        { world: string; seq: number; command: InferIn<W['command']> },
        { world: string; seq: number; command: InferOut<W['command']> }
      >
      output: Schema<CommandResult>
    }
    mpClock: { input: Schema<{ world: string; sentAt: number }>; output: Schema<{ sentAt: number; serverTime: number }> }
  }
  serverToClient: {
    'mp.state': { payload: Schema<StateFrame<StateOf<W>>> }
    'mp.message': { payload: Schema<{ world: string; message: MessageOf<W> }> }
    'mp.seat': { payload: Schema<{ world: string; player: PlayerId; change: SeatChange }> }
    'mp.closed': { payload: Schema<{ world: string; reason: WorldClosedReason }> }
  }
}

export interface MultiplayerFragment<W extends AnyWorld> {
  shared: MultiplayerSurface<W>
  collections: { mpWorlds: { schema: Schema<WorldRow>; key: 'id' } }
}

export type MultiplayerContract<W extends AnyWorld> = ContractPlugin<MultiplayerFragment<W>> & { readonly world: W }

export declare function multiplayerContract<W extends AnyWorld>(world: W): MultiplayerContract<W>

type Awaitable<T> = T | Promise<T>

export interface AuthorizeArgs<Ctx> {
  joiner: ConnDescriptor
  player: PlayerId
  world: string
  exists: boolean
  ctx: Ctx
}

export interface MultiplayerServerOptions<W extends AnyWorld, Ctx> {
  world: W
  onlyWorld: string | null
  authorize: (args: AuthorizeArgs<Ctx>) => Awaitable<false | ([ProfileOf<W>] extends [undefined] ? true : { profile: ProfileOf<W> })>
  seatGraceMs?: number
  saveEveryMs?: number
}

export type MultiplayerErrorCode = 'WRONG_WORLD' | 'WORLD_FULL' | 'NOT_SEATED'

export interface WorldSnapshot<State> {
  id: string
  tick: number
  state: State
  seats: PlayerId[]
  live: boolean
  updatedAt: number
}
export type WorldSummary = Omit<WorldSnapshot<unknown>, 'state'>

export interface MultiplayerServer<W extends AnyWorld> {
  plugin: SuperLinePlugin<MultiplayerSurface<W>>
  worlds: {
    get(id: string): Promise<WorldSnapshot<StateOf<W>> | undefined>
    list(): Promise<WorldSummary[]>
    delete(id: string): Promise<boolean>
  }
}

export declare function multiplayer<W extends AnyWorld, Ctx = unknown>(
  opts: MultiplayerServerOptions<W, Ctx>,
): MultiplayerServer<W>

export interface WorldEvents<W extends AnyWorld> {
  frame: StateFrame<StateOf<W>>
  message: MessageOf<W>
  seat: { player: PlayerId; change: SeatChange }
  rejected: { seq: number; code: string; reason?: string }
  closed: { reason: WorldClosedReason | 'left' | 'disconnected' }
}

export interface World<W extends AnyWorld> {
  readonly id: string
  readonly seat: PlayerId
  readonly tick: number
  readonly state: StateOf<W>
  readonly predicted: StateOf<W>
  at(id: EntityId): EntityOf<W> | undefined
  send(command: CommandOf<W>): Promise<CommandResult>
  on<K extends keyof WorldEvents<W>>(type: K, listener: (event: WorldEvents<W>[K]) => void): () => void
  leave(): Promise<void>
}

export interface MultiplayerClient<W extends AnyWorld> {
  join(world: string): Promise<World<W>>
  readonly serverTime: () => number
}

export interface MultiplayerClientOptions {
  interpolationDelayMs?: number
  clockEveryMs?: number
}

export declare function multiplayerClient<C extends Contract, R extends RoleOf<C>, W extends AnyWorld>(
  client: SuperLineClient<C, R>,
  contract: { readonly world: W },
  opts?: MultiplayerClientOptions,
): MultiplayerClient<W>
