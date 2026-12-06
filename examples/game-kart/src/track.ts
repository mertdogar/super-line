import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as z from 'zod'

export const TRACK_FORMAT = 'super-line-kart-track'
export const TRACK_VERSION = 1

const vec3 = z.tuple([z.number(), z.number(), z.number()])
const quat = z.tuple([z.number(), z.number(), z.number(), z.number()])
const placement = z.object({ position: vec3, rotation: quat })

const trackSchema = z.object({
  format: z.literal(TRACK_FORMAT),
  version: z.literal(TRACK_VERSION),
  name: z.string(),
  mesh: z.object({ vertices: z.array(z.number()), indices: z.array(z.number().int().min(0)) }),
  spawns: z.array(placement).min(1),
  checkpoints: z
    .array(
      z.object({ position: vec3, forward: vec3, halfWidth: z.number().positive(), halfHeight: z.number().positive() }),
    )
    .min(2),
  props: z.array(placement),
})

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number]
export type Track = z.infer<typeof trackSchema>
export type Checkpoint = Track['checkpoints'][number]

export interface LoadedTrack {
  track: Track
  /** SHA-256 of the file's bytes, lowercase hex: what a client sends to prove it drives the same track. */
  hash: string
}

export function parseTrack(bytes: Uint8Array): LoadedTrack {
  const track = trackSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
  const { vertices, indices } = track.mesh
  if (vertices.length % 3 || indices.length % 3) throw new TypeError('mesh vertices and indices come in threes')
  if (indices.some((i) => i * 3 >= vertices.length)) throw new TypeError('a mesh index points past the vertices')
  return { track, hash: createHash('sha256').update(bytes).digest('hex') }
}

export const loadTrack = (path: string | URL): LoadedTrack => parseTrack(readFileSync(path))

const side = (c: Checkpoint): Vec3 => {
  const [fx, , fz] = c.forward
  const len = Math.sqrt(fx * fx + fz * fz)
  return [fz / len, 0, -fx / len]
}

/** Whether moving from `a` to `b` passes through the gate in its forward direction. */
export function crossesGate(c: Checkpoint, a: Vec3, b: Vec3): boolean {
  const [px, py, pz] = c.position
  const [fx, fy, fz] = c.forward
  const da = (a[0] - px) * fx + (a[1] - py) * fy + (a[2] - pz) * fz
  const db = (b[0] - px) * fx + (b[1] - py) * fy + (b[2] - pz) * fz
  if (!(da < 0 && db >= 0)) return false
  const t = da / (da - db)
  const x = a[0] + (b[0] - a[0]) * t - px
  const y = a[1] + (b[1] - a[1]) * t - py
  const z = a[2] + (b[2] - a[2]) * t - pz
  const [sx, , sz] = side(c)
  return Math.abs(x * sx + z * sz) <= c.halfWidth && Math.abs(y) <= c.halfHeight
}
