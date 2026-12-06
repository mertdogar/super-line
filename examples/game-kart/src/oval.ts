import type { Vec3 } from './track.js'

/**
 * The centre line of tracks/oval.json, for the bench's drivers. The track itself is authored in Unity (unity/kart)
 * and exported from there; this only describes its shape: two straights along z joined by half circles, driven with
 * the right-hand straight going +z.
 */
export const RADIUS = 25
export const STRAIGHT = 60
export const LENGTH = 2 * STRAIGHT + 2 * Math.PI * RADIUS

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
