import * as z from 'zod'
import { SuperLineError } from '@super-line/core'
import { defineWorld, reject } from '@super-line/plugin-multiplayer'
import { decodeBody, encodeBody } from './body.js'
import { prepareSim, releaseSim, simOf } from './sim.js'
import { crossesGate, loadTrack } from './track.js'
import type { LoadedTrack, Vec3 } from './track.js'

export const OVAL = loadTrack(new URL('../tracks/oval.json', import.meta.url))
export const TRACKS: ReadonlyMap<string, LoadedTrack> = new Map([[OVAL.hash, OVAL]])
export const LAPS = 3
export const MAX_KARTS = 8
/** Inputs are kept to hundredths, so a frame carries short numbers. */
const INPUT_SCALE = 100

const int = z.number().int()
const body = z.string()
const input = z.object({
  steer: z.number().min(-1).max(1),
  throttle: z.number().min(-1).max(1),
  brake: z.number().min(0).max(1),
})
const kart = z.object({
  name: z.string(),
  input,
  /** Index of the checkpoint the kart must cross next; 0 is the start and finish line. */
  next: int.min(0),
  /** 0 before the kart first crosses the start line, then the lap it is on. */
  lap: int.min(0),
  /** Finishing position, 0 while racing. */
  place: int.min(0),
  body,
})
const state = z.object({
  world: z.string(),
  /** SHA-256 of the track file. */
  track: z.string(),
  laps: int.positive(),
  /** Each player's seat: the key of their kart in `karts`, and their grid spot. Changes only on join and leave. */
  seats: z.record(z.string(), int.min(0)),
  /** By seat number, so a per-tick patch names each kart by one character. */
  karts: z.record(z.string(), kart),
  props: z.array(body),
})
const profile = z.object({ name: z.string().max(64) })

export type State = z.infer<typeof state>
export type Kart = z.infer<typeof kart>
export type Input = z.infer<typeof input>

/** A world id is `<name>@<track hash>`: the join carries the hash of the track file the client drives. */
export const worldId = (name: string, hash = OVAL.hash): string => `${name}@${hash}`

export function trackOf(world: string): LoadedTrack | undefined {
  const at = world.lastIndexOf('@')
  return at < 0 ? undefined : TRACKS.get(world.slice(at + 1))
}

/** Refuse a world whose track this server does not have, then load the world's Jolt module. */
export async function admit(world: string): Promise<void> {
  if (!trackOf(world)) throw new SuperLineError('TRACK_MISMATCH', 'This server does not have that track')
  await prepareSim(world)
}

export function raceState(world: string, { track, hash }: LoadedTrack = OVAL): State {
  return {
    world,
    track: hash,
    laps: LAPS,
    seats: {},
    karts: {},
    props: track.props.map((p) =>
      encodeBody({ position: p.position, rotation: p.rotation, linear: [0, 0, 0], angular: [0, 0, 0] }),
    ),
  }
}

export function seed(world: string): State {
  const loaded = trackOf(world)
  if (!loaded) throw new SuperLineError('TRACK_MISMATCH', 'This server does not have that track')
  return raceState(world, loaded)
}

const quantize = (x: number): number => Math.round(x * INPUT_SCALE) / INPUT_SCALE + 0

const BRAKING: Input = { steer: 0, throttle: 0, brake: 1 }

/** Count checkpoints crossed between two positions, in order; the start line after the last lap finishes the kart. */
export function progress(s: State, k: Kart, from: Vec3, to: Vec3): void {
  if (k.place) return
  const gates = TRACKS.get(s.track)!.track.checkpoints
  if (!crossesGate(gates[k.next]!, from, to)) return
  if (k.next === 0) {
    if (k.lap === s.laps) {
      k.place = Object.values(s.karts).filter((o) => o.place).length + 1
      k.input = { ...BRAKING }
      return
    }
    k.lap++
  }
  k.next = (k.next + 1) % gates.length
}

/** The kart a player drives, if they hold a seat. */
export const kartOf = (s: State, player: string): Kart | undefined => {
  const seat = s.seats[player]
  return seat === undefined ? undefined : s.karts[seat]
}

export const kartWorld = defineWorld({
  state,
  command: input,
  profile,
  tickRate: 30,
  sendRate: 30,
  maxPlayers: MAX_KARTS,

  initialState: () => raceState(''),

  // The only command is the kart's input, worthless once a newer one exists.
  fast: () => true,

  onJoin(s, { player, profile: p }) {
    const { track } = TRACKS.get(s.track)!
    const taken = new Set(Object.values(s.seats))
    const seat = track.spawns.findIndex((_, i) => !taken.has(i))
    if (seat < 0) throw new Error('no free grid spot')
    const spawn = track.spawns[seat]!
    s.seats[player] = seat
    s.karts[seat] = {
      name: p.name,
      input: { steer: 0, throttle: 0, brake: 0 },
      next: 0,
      lap: 0,
      place: 0,
      body: encodeBody({ position: spawn.position, rotation: spawn.rotation, linear: [0, 0, 0], angular: [0, 0, 0] }),
    }
  },

  onLeave(s, { player, players }) {
    const seat = s.seats[player]
    delete s.seats[player]
    if (seat !== undefined) delete s.karts[seat]
    if (players.length <= 1) releaseSim(s.world)
  },

  onCommand(s, command, { player }) {
    const k = kartOf(s, player)
    if (!k) reject('NO_KART')
    if (k.place) reject('FINISHED', 'The kart has finished the race')
    k.input = { steer: quantize(command.steer), throttle: quantize(command.throttle), brake: quantize(command.brake) }
  },

  onTick(s, { dt }) {
    const sim = simOf(s.world, TRACKS.get(s.track)!.track)
    if (!sim) return
    const before = new Map(Object.entries(s.karts).map(([id, k]) => [id, decodeBody(k.body).position]))
    sim.tick(s, dt)
    for (const id of Object.keys(s.karts).sort()) {
      const from = before.get(id)
      const k = s.karts[id]!
      if (from) progress(s, k, from, decodeBody(k.body).position)
    }
  },
})
