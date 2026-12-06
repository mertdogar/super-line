/*
 * Kart handling: one rigid body, four rays down, forces out. Jolt integrates the body and resolves collisions; this
 * file only decides the force and torque to add before each physics step. It is written to be mirrored line by line
 * in C#, so it uses plain numbers and tuples, no engine types, and from Math only sqrt, sin, cos, abs, min and max.
 *
 * Frame: right-handed, +y up, metres, seconds, newtons. A kart's local forward is +z and its local right is -x.
 * Steer +1 turns right (clockwise seen from above).
 */

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number]

export const KART_HALF_EXTENTS: Vec3 = [0.6, 0.25, 0.9]
export const KART_MASS = 150
export const KART_FRICTION = 0.1
export const KART_RESTITUTION = 0.1
export const KART_ANGULAR_DAMPING = 0.5

/** Wheel attachment points in the kart's local frame: front left, front right, rear left, rear right. */
export const WHEELS: readonly Vec3[] = [
  [0.5, -0.1, 0.7],
  [-0.5, -0.1, 0.7],
  [0.5, -0.1, -0.7],
  [-0.5, -0.1, -0.7],
]
const FRONT_WHEELS = 2

/** Length of each suspension ray from its attachment point; the spring is relaxed when the ground is this far. */
export const SUSPENSION_LENGTH = 0.5
/** N per metre of compression, per wheel. */
export const SUSPENSION_STIFFNESS = 5000
/** N per m/s of compression speed, per wheel. */
export const SUSPENSION_DAMPING = 600
/** Most a wheel can push sideways or along, as a share of its suspension force. */
export const TYRE_FRICTION = 1.2
/** N per m/s of sideways slip, per wheel, before the friction limit. */
export const LATERAL_GRIP = 1500
/** N of forward push at full throttle, over all wheels on the ground; reverse gets REVERSE_SHARE of it. */
export const DRIVE_FORCE = 2000
export const REVERSE_SHARE = 0.5
/** N per m/s of rolling speed, per wheel: what slows a coasting kart. */
export const ROLLING_DAMPING = 10
/** N per m/s of rolling speed, per wheel, at full brake. */
export const BRAKE_DAMPING = 1500
/** Below this rolling speed, with no throttle, a wheel holds the kart still. */
export const HOLD_SPEED = 0.5
/** N per m/s of rolling speed, per wheel, while holding. */
export const HOLD_DAMPING = 1500
/** N per (m/s)^2 of air drag on the whole kart. */
export const AIR_DRAG = 4
/** Front wheel angle at full steer, radians. */
export const MAX_STEER = 0.45

export interface KartInput {
  /** -1 full left … +1 full right. */
  steer: number
  /** -1 full reverse … +1 full forward. */
  throttle: number
  /** 0 … 1. */
  brake: number
}

export interface KartBody {
  /** Centre of mass, world space. */
  position: Vec3
  /** Unit quaternion x, y, z, w. */
  rotation: Quat
  linear: Vec3
  /** World space, radians per second. */
  angular: Vec3
}

export interface RayHit {
  /** Distance from the ray's origin to the hit, metres. */
  distance: number
  /** Unit surface normal at the hit. */
  normal: Vec3
}

/** Cast a ray against the track only (never a kart or a prop). `direction` is a unit vector. */
export type CastRay = (origin: Vec3, direction: Vec3, length: number) => RayHit | undefined

export interface KartForces {
  /** Total force at the centre of mass, N. */
  force: Vec3
  /** Total torque about the centre of mass, N·m. */
  torque: Vec3
  /** Wheels touching the track. */
  grounded: number
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const length = (a: Vec3): number => Math.sqrt(dot(a, a))
export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))

/** Rotate `v` by the unit quaternion `q`. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const u: Vec3 = [q[0], q[1], q[2]]
  const t = scale(cross(u, v), 2)
  return add(add(v, scale(t, q[3])), cross(u, t))
}

/** `v` with its component along the unit vector `n` removed, made unit length; undefined if nothing is left. */
function along(v: Vec3, n: Vec3): Vec3 | undefined {
  const p = sub(v, scale(n, dot(v, n)))
  const len = length(p)
  return len > 1e-6 ? scale(p, 1 / len) : undefined
}

/** The force and torque to add to a kart before one physics step. */
export function kartForces(body: KartBody, input: KartInput, castRay: CastRay): KartForces {
  const steer = clamp(input.steer, -1, 1)
  const throttle = clamp(input.throttle, -1, 1)
  const brake = clamp(input.brake, 0, 1)
  const q = body.rotation
  const up = rotate(q, [0, 1, 0])
  const down = scale(up, -1)
  const angle = -steer * MAX_STEER
  const steered: Vec3 = [Math.sin(angle), 0, Math.cos(angle)]
  const straight: Vec3 = [0, 0, 1]

  let force: Vec3 = [0, 0, 0]
  let torque: Vec3 = [0, 0, 0]
  let grounded = 0
  const hits: Array<{ r: Vec3; normal: Vec3; load: number; heading: Vec3 }> = []

  for (let i = 0; i < WHEELS.length; i++) {
    const local = WHEELS[i]!
    const origin = add(body.position, rotate(q, local))
    const hit = castRay(origin, down, SUSPENSION_LENGTH)
    if (!hit) continue
    grounded++
    const r = rotate(q, [local[0], 0, local[2]])
    const pointVelocity = add(body.linear, cross(body.angular, r))
    const compression = SUSPENSION_LENGTH - hit.distance
    const load = Math.max(0, SUSPENSION_STIFFNESS * compression - SUSPENSION_DAMPING * dot(pointVelocity, up))
    const push = scale(up, load)
    force = add(force, push)
    torque = add(torque, cross(rotate(q, local), push))
    hits.push({ r, normal: hit.normal, load, heading: rotate(q, i < FRONT_WHEELS ? steered : straight) })
  }

  for (const { r, normal, load, heading } of hits) {
    const forward = along(heading, normal)
    if (!forward) continue
    const side = cross(normal, forward)
    const pointVelocity = add(body.linear, cross(body.angular, r))
    const limit = TYRE_FRICTION * load
    const slip = dot(pointVelocity, side)
    const rolling = dot(pointVelocity, forward)

    const drive = (throttle >= 0 ? throttle : throttle * REVERSE_SHARE) * (DRIVE_FORCE / grounded)
    const holding = throttle === 0 && Math.abs(rolling) < HOLD_SPEED
    const damping = holding ? HOLD_DAMPING : ROLLING_DAMPING + brake * BRAKE_DAMPING
    const longitudinal = clamp(drive - rolling * damping, -limit, limit)
    const lateral = clamp(-slip * LATERAL_GRIP, -limit, limit)

    const f = add(scale(forward, longitudinal), scale(side, lateral))
    force = add(force, f)
    torque = add(torque, cross(r, f))
  }

  const speed = length(body.linear)
  force = add(force, scale(body.linear, -AIR_DRAG * speed))
  return { force, torque, grounded }
}
