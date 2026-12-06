import { writeFileSync } from 'node:fs'
import { decodeBody, encodeBody } from '../src/body.js'
import { prepareSim, releaseSim, simOf } from '../src/sim.js'
import type { SimState } from '../src/sim.js'
import { OVAL } from '../src/world.js'
import type { Input } from '../src/world.js'

/**
 * Drives one kart through the server's own simulation (no crates: the client does not simulate them) and records the
 * input and the encoded body of every tick, for the Unity client's prediction parity test.
 */
const TICKS = 90
const DT = 1 / 30
const idle: Input = { steer: 0, throttle: 0, brake: 0 }
const scenarios: Array<{ name: string; input: (tick: number) => Input }> = [
  { name: 'rest', input: () => idle },
  { name: 'throttle', input: () => ({ ...idle, throttle: 1 }) },
  { name: 'steer', input: (t) => ({ ...idle, throttle: 1, steer: t < 30 ? 0 : 0.5 }) },
  { name: 'brake', input: (t) => (t < 45 ? { ...idle, throttle: 1 } : { ...idle, brake: 1 }) },
  { name: 'wall', input: (t) => ({ ...idle, throttle: 1, steer: t < 20 ? 0 : 0.6 }) },
]

const spawn = OVAL.track.spawns[0]!
const start = encodeBody({ position: spawn.position, rotation: spawn.rotation, linear: [0, 0, 0], angular: [0, 0, 0] })
const out = []
for (const scenario of scenarios) {
  const world = `parity-${scenario.name}`
  await prepareSim(world)
  const sim = simOf(world, OVAL.track)!
  const state: SimState = { karts: { '0': { input: idle, body: start } }, props: [] }
  const ticks = []
  for (let t = 0; t < TICKS; t++) {
    const input = scenario.input(t)
    state.karts['0']!.input = input
    sim.tick(state, DT)
    ticks.push({ input, body: state.karts['0']!.body })
  }
  releaseSim(world)
  const end = decodeBody(ticks.at(-1)!.body)
  console.log(`${scenario.name}: ends at ${end.position.map((x) => x.toFixed(2)).join(', ')}, ${end.linear.map((x) => x.toFixed(2)).join(', ')} m/s`)
  out.push({ name: scenario.name, dt: DT, start, ticks })
}
const file = new URL('../../../unity/kart/Assets/Kart/Tests/EditMode/parity-vectors.json', import.meta.url)
writeFileSync(file, `[\n${out.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`)
console.log(`${out.length} drives of ${TICKS} ticks written`)
