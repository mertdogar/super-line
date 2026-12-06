import { TRACK_FORMAT, TRACK_VERSION } from './track.js'
import type { Quat, Track, Vec3 } from './track.js'

/** A stadium: two straights along z joined by half circles, driven with the right-hand straight going +z. */
export const RADIUS = 25
export const STRAIGHT = 60
export const HALF_WIDTH = 6
export const WALL_HEIGHT = 1.2
export const LENGTH = 2 * STRAIGHT + 2 * Math.PI * RADIUS
const STRAIGHT_STEP = 5
const CURVE_SEGMENTS = 16
const START = 12
const GATES = 8
const GRID_ROWS = 4
const GRID_GAP = 4
const GRID_LANE = 2.5
const SPAWN_HEIGHT = 0.6
const PROP_HEIGHT = 0.4

const round = (x: number): number => Math.round(x * 1e4) / 1e4 + 0

/** The centre line at distance `u` along it: where, and the unit direction of travel. */
export function centerline(u: number): { at: Vec3; dir: Vec3 } {
  const half = STRAIGHT / 2
  const arc = Math.PI * RADIUS
  let s = ((u % LENGTH) + LENGTH) % LENGTH
  if (s < STRAIGHT) return { at: [RADIUS, 0, -half + s], dir: [0, 0, 1] }
  s -= STRAIGHT
  if (s < arc) {
    const t = s / RADIUS
    return { at: [RADIUS * Math.cos(t), 0, half + RADIUS * Math.sin(t)], dir: [-Math.sin(t), 0, Math.cos(t)] }
  }
  s -= arc
  if (s < STRAIGHT) return { at: [-RADIUS, 0, half - s], dir: [0, 0, -1] }
  s -= STRAIGHT
  const t = Math.PI + s / RADIUS
  return { at: [RADIUS * Math.cos(t), 0, -half + RADIUS * Math.sin(t)], dir: [-Math.sin(t), 0, Math.cos(t)] }
}

/** Outward from the track's centre, across the road. */
const outward = (dir: Vec3): Vec3 => [dir[2], 0, -dir[0]]

/** A rotation about +y that turns +z to `dir`. */
const facing = (dir: Vec3): Quat => {
  const yaw = Math.atan2(dir[0], dir[2])
  return [0, round(Math.sin(yaw / 2)), 0, round(Math.cos(yaw / 2))]
}

const offset = (u: number, across: number, up = 0): Vec3 => {
  const { at, dir } = centerline(u)
  const o = outward(dir)
  return [round(at[0] + o[0] * across), round(up), round(at[2] + o[2] * across)]
}

export function ovalTrack(): Track {
  const stations: number[] = []
  for (let s = 0; s < STRAIGHT; s += STRAIGHT_STEP) stations.push(s)
  for (let i = 0; i < CURVE_SEGMENTS; i++) stations.push(STRAIGHT + (i / CURVE_SEGMENTS) * Math.PI * RADIUS)
  for (let s = 0; s < STRAIGHT; s += STRAIGHT_STEP) stations.push(STRAIGHT + Math.PI * RADIUS + s)
  for (let i = 0; i < CURVE_SEGMENTS; i++)
    stations.push(2 * STRAIGHT + Math.PI * RADIUS + (i / CURVE_SEGMENTS) * Math.PI * RADIUS)

  const vertices: number[] = []
  for (const u of stations) {
    const ring = [-HALF_WIDTH, HALF_WIDTH].map((across) => offset(u, across))
    const tops = [-HALF_WIDTH, HALF_WIDTH].map((across) => offset(u, across, WALL_HEIGHT))
    for (const p of [...ring, ...tops]) vertices.push(...p)
  }

  const at = (i: number): Vec3 => [vertices[i * 3]!, vertices[i * 3 + 1]!, vertices[i * 3 + 2]!]
  const indices: number[] = []
  const tri = (a: number, b: number, c: number, want: Vec3): void => {
    const [ax, ay, az] = at(a)
    const [bx, by, bz] = at(b)
    const [cx, cy, cz] = at(c)
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    indices.push(...(n[0] * want[0] + n[1] * want[1] + n[2] * want[2] >= 0 ? [a, b, c] : [a, c, b]))
  }
  for (let i = 0; i < stations.length; i++) {
    const j = (i + 1) % stations.length
    const [inA, outA, inTopA, outTopA] = [i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3]
    const [inB, outB, inTopB, outTopB] = [j * 4, j * 4 + 1, j * 4 + 2, j * 4 + 3]
    const out = outward(centerline(stations[i]!).dir)
    const inward: Vec3 = [-out[0], 0, -out[2]]
    tri(inA, outA, outB, [0, 1, 0])
    tri(inA, outB, inB, [0, 1, 0])
    tri(inA, inB, inTopB, out)
    tri(inA, inTopB, inTopA, out)
    tri(outA, outB, outTopB, inward)
    tri(outA, outTopB, outTopA, inward)
  }

  const spawns = []
  for (let row = 0; row < GRID_ROWS; row++)
    for (const lane of [-GRID_LANE, GRID_LANE]) {
      const u = START - GRID_GAP * (row + 1)
      spawns.push({ position: offset(u, lane, SPAWN_HEIGHT), rotation: facing(centerline(u).dir) })
    }

  const checkpoints = []
  for (let k = 0; k < GATES; k++) {
    const u = START + (k * LENGTH) / GATES
    const { dir } = centerline(u)
    checkpoints.push({
      position: offset(u, 0),
      forward: dir.map(round) as Vec3,
      halfWidth: HALF_WIDTH,
      halfHeight: 3,
    })
  }

  const props = [
    [STRAIGHT + 20, -2],
    [STRAIGHT + 20, 2],
    [STRAIGHT + 40, 0],
    [STRAIGHT + Math.PI * RADIUS + 20, -2.5],
    [STRAIGHT + Math.PI * RADIUS + 20, 2.5],
    [STRAIGHT + Math.PI * RADIUS + 35, 0],
    [2 * STRAIGHT + Math.PI * RADIUS + 25, -1.5],
    [2 * STRAIGHT + Math.PI * RADIUS + 25, 1.5],
  ].map(([u, across]) => ({ position: offset(u!, across!, PROP_HEIGHT), rotation: facing(centerline(u!).dir) }))

  return {
    format: TRACK_FORMAT,
    version: TRACK_VERSION,
    name: 'oval',
    mesh: { vertices, indices },
    spawns,
    checkpoints,
    props,
  }
}
