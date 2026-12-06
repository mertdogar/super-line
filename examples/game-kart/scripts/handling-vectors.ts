import { writeFileSync } from 'node:fs'
import { dot, kartForces } from '../src/kart.js'
import type { CastRay, KartBody, KartInput, Quat, Vec3 } from '../src/kart.js'

/**
 * Vectors for the Unity client's KartHandling: kartForces against a fake track, a plane through the origin with
 * normal `n` that ends at x = `edge` (rays from beyond it miss). The C# test casts rays against the same plane.
 */
let seed = 7
const random = (): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}
const between = (lo: number, hi: number): number => lo + (hi - lo) * random()
const unit = (v: number[]): number[] => {
  const l = Math.sqrt(v.reduce((s, x) => s + x * x, 0))
  return v.map((x) => x / l)
}

const fakeTrack =
  (n: Vec3, edge: number): CastRay =>
  (origin, direction, length) => {
    if (origin[0] > edge) return undefined
    const toward = -dot(n, direction)
    if (toward <= 0) return undefined
    const distance = dot(n, origin) / toward
    if (distance < 0 || distance > length) return undefined
    return { distance, normal: n }
  }

const cases = []
for (let i = 0; i < 40; i++) {
  const n = unit([between(-0.2, 0.2), 1, between(-0.2, 0.2)]) as Vec3
  const edge = i % 5 === 4 ? between(-0.6, 0.6) : 100
  const body: KartBody = {
    position: [between(-2, 2), between(0.2, 0.75), between(-2, 2)],
    rotation: unit([between(-0.1, 0.1), between(-1, 1), between(-0.1, 0.1), between(0.2, 1)]) as Quat,
    linear: [between(-15, 15), between(-2, 2), between(-15, 15)],
    angular: [between(-1, 1), between(-3, 3), between(-1, 1)],
  }
  if (i % 7 === 0) body.linear = [between(-0.3, 0.3), 0, between(-0.3, 0.3)]
  const input: KartInput = {
    steer: Math.round(between(-1.2, 1.2) * 100) / 100,
    throttle: i % 7 === 0 ? 0 : Math.round(between(-1.2, 1.2) * 100) / 100,
    brake: Math.round(between(-0.2, 1.2) * 100) / 100,
  }
  cases.push({ plane: { normal: n, edge }, body, input, ...kartForces(body, input, fakeTrack(n, edge)) })
}
const file = new URL('../../../unity/kart/Assets/Kart/Tests/EditMode/handling-vectors.json', import.meta.url)
writeFileSync(file, `[\n${cases.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`)
console.log(`${cases.length} handling vectors written`)
