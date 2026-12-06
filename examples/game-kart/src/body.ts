import type { KartBody } from './kart.js'

/**
 * A body in the world's JSON: 27 bytes, base64 (36 characters, no padding), all little-endian.
 *   0–8    position x, y, z     int24 each, millimetres            ±8388.607 m
 *   9–14   rotation x, y, z     int16 each, × 32767                w ≥ 0, rebuilt from x, y, z
 *   15–20  linear velocity      int16 each, mm/s                   ±32.767 m/s, saturating
 *   21–26  angular velocity     int16 each, mrad/s, world space    ±32.767 rad/s, saturating
 * An int24 is stored as its high 16 bits (int16) followed by its low 8 bits (uint8).
 * One string, so a body that changed is replaced whole in a patch and a body that did not costs nothing.
 */
export type BodyCode = string

export const BODY_BYTES = 27
export const POSITION_SCALE = 1000
export const ROTATION_SCALE = 32767
export const VELOCITY_SCALE = 1000
export const ANGULAR_SCALE = 1000
export const INT16_MAX = 32767
export const INT24_MAX = 8388607

const fixed = (x: number, scale: number, limit: number): number =>
  Math.max(-limit, Math.min(limit, Math.round(x * scale))) + 0

export function encodeBody(b: KartBody): BodyCode {
  const bytes = new Uint8Array(BODY_BYTES)
  const view = new DataView(bytes.buffer)
  const q = b.rotation[3] < 0 ? b.rotation.map((x) => -x) : b.rotation
  b.position.forEach((x, i) => {
    const v = fixed(x, POSITION_SCALE, INT24_MAX)
    view.setInt16(i * 3, v >> 8, true)
    view.setUint8(i * 3 + 2, v & 0xff)
  })
  for (let i = 0; i < 3; i++) view.setInt16(9 + i * 2, fixed(q[i]!, ROTATION_SCALE, INT16_MAX), true)
  b.linear.forEach((x, i) => view.setInt16(15 + i * 2, fixed(x, VELOCITY_SCALE, INT16_MAX), true))
  b.angular.forEach((x, i) => view.setInt16(21 + i * 2, fixed(x, ANGULAR_SCALE, INT16_MAX), true))
  return Buffer.from(bytes).toString('base64')
}

export function decodeBody(code: BodyCode): KartBody {
  const bytes = Buffer.from(code, 'base64')
  if (bytes.byteLength !== BODY_BYTES) throw new TypeError(`a body is ${BODY_BYTES} bytes`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, BODY_BYTES)
  const p = (i: number) => (view.getInt16(i * 3, true) * 256 + view.getUint8(i * 3 + 2)) / POSITION_SCALE
  const i16 = (at: number, scale: number) => view.getInt16(at, true) / scale
  const x = i16(9, ROTATION_SCALE)
  const y = i16(11, ROTATION_SCALE)
  const z = i16(13, ROTATION_SCALE)
  const w = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))
  const n = Math.sqrt(x * x + y * y + z * z + w * w)
  return {
    position: [p(0), p(1), p(2)],
    rotation: [x / n, y / n, z / n, w / n],
    linear: [i16(15, VELOCITY_SCALE), i16(17, VELOCITY_SCALE), i16(19, VELOCITY_SCALE)],
    angular: [i16(21, ANGULAR_SCALE), i16(23, ANGULAR_SCALE), i16(25, ANGULAR_SCALE)],
  }
}
