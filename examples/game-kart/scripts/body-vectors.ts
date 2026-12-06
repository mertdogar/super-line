import { writeFileSync } from 'node:fs'
import { INT16_MAX, INT24_MAX, decodeBody, encodeBody } from '../src/body.js'
import type { KartBody } from '../src/kart.js'

const p = INT24_MAX / 1000
const v = INT16_MAX / 1000
const half = Math.SQRT1_2
const bodies: KartBody[] = [
  { position: [0, 0, 0], rotation: [0, 0, 0, 1], linear: [0, 0, 0], angular: [0, 0, 0] },
  { position: [22.5, 0.6, -22], rotation: [0, 0.3894, 0, 0.9211], linear: [1.5, -0.25, 17.9], angular: [0.1, -2, 0.3] },
  { position: [-1.0005, 2.4999, 3.0015], rotation: [0.1, -0.2, 0.3, -0.927], linear: [-3, 0, 3], angular: [0, 0, -0.001] },
  { position: [p, -p, p], rotation: [half, 0, 0, half], linear: [v, -v, v], angular: [-v, v, -v] },
  { position: [-p, p, -p], rotation: [0, 0, -half, half], linear: [40, -40, 33], angular: [50, -50, 0] },
  { position: [9000, -9000, 0.0004], rotation: [1, 0, 0, 0], linear: [0, 0, 0], angular: [0, 0, 0] },
  { position: [-0.0004, 0.0006, -0.0015], rotation: [0.5, 0.5, 0.5, 0.5], linear: [0.0004, -0.0006, 0], angular: [0, 0, 0] },
]
const vectors = bodies.map((input) => {
  const code = encodeBody(input)
  return { input, code, decoded: decodeBody(code) }
})
const file = new URL('../../../unity/kart/Assets/Kart/Tests/EditMode/body-vectors.json', import.meta.url)
writeFileSync(file, `[\n${vectors.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`)
console.log(`${vectors.length} body vectors written`)
