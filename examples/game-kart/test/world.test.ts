import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { PlayerContext, TickContext } from '@super-line/plugin-multiplayer'
import { diff } from '../../../packages/plugin-multiplayer/src/patch.js'
import { BODY_BYTES, decodeBody, encodeBody } from '../src/body.js'
import { rotate } from '../src/kart.js'
import type { Quat, Vec3 } from '../src/kart.js'
import { ovalTrack } from '../src/oval.js'
import { releaseSim, simCount } from '../src/sim.js'
import { crossesGate } from '../src/track.js'
import { OVAL, admit, kartOf, kartWorld, progress, raceState, worldId } from '../src/world.js'
import type { Input, State } from '../src/world.js'

const opened: string[] = []
afterEach(() => {
  for (const id of opened.splice(0)) releaseSim(id)
})

let names = 0
async function race(): Promise<State> {
  const id = worldId(`test-${names++}`)
  await admit(id)
  opened.push(id)
  return raceState(id)
}

const base = { tick: 0, now: 0, predicting: false, send() {}, broadcast() {} }
const playerCtx = (s: State, player: string): PlayerContext<never, { name: string }> => ({
  ...base,
  players: Object.keys(s.seats),
  player,
  profile: { name: player },
})
const join = (s: State, player: string): void => kartWorld.onJoin!(s, playerCtx(s, player))
const tick = (s: State, n = 1): void => {
  const ctx: TickContext<never> = { ...base, players: Object.keys(s.seats), dt: 1 / 30 }
  for (let i = 0; i < n; i++) kartWorld.onTick!(s, ctx)
}
const drive = (s: State, player: string, input: Partial<Input>): void => {
  kartOf(s, player)!.input = { steer: 0, throttle: 0, brake: 0, ...input }
}
const bodyOf = (s: State, player: string) => decodeBody(kartOf(s, player)!.body)
const yaw = (q: Quat): number => {
  const f = rotate(q, [0, 0, 1])
  return Math.atan2(f[0], f[2])
}
const upright = (q: Quat): number => rotate(q, [0, 1, 0])[1]
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

describe('the track file', () => {
  it('is the generated oval, and its hash file matches its bytes', () => {
    const file = new URL('../tracks/oval.json', import.meta.url)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(ovalTrack())
    const sum = readFileSync(new URL('../tracks/oval.json.sha256', import.meta.url), 'utf8').split(' ')[0]
    expect(sum).toBe(OVAL.hash)
  })
})

describe('the body encoding', () => {
  const still = { linear: [0, 0, 0] as Vec3, angular: [0, 0, 0] as Vec3 }
  const close = (a: number[], b: number[], within: number) =>
    a.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThanOrEqual(within))

  it('is 36 base64 characters of 27 bytes', () => {
    const code = encodeBody({ position: [1, 2, 3], rotation: [0, 0, 0, 1], ...still })
    expect(code).toMatch(/^[A-Za-z0-9+/]{36}$/)
    expect(Buffer.from(code, 'base64').byteLength).toBe(BODY_BYTES)
  })

  it('round-trips the ends of every range', () => {
    for (const sign of [1, -1]) {
      const body = {
        position: [8388.607, -0.001, 0.0005].map((x) => x * sign) as Vec3,
        rotation: [0, 0, 0, 1] as Quat,
        linear: [32.767, -32.767, 0.001].map((x) => x * sign) as Vec3,
        angular: [32.767, -32.767, -0.001].map((x) => x * sign) as Vec3,
      }
      const back = decodeBody(encodeBody(body))
      close(back.position, body.position, 0.0005)
      close(back.linear, body.linear, 0.0005)
      close(back.angular, body.angular, 0.0005)
      expect(back.rotation).toEqual([0, 0, 0, 1])
    }
  })

  it('saturates past the velocity ranges and keeps a rotation within 1e-4', () => {
    const h = Math.SQRT1_2
    const back = decodeBody(
      encodeBody({ position: [0, 0, 0], rotation: [0, -h, 0, -h], linear: [50, -50, 0], angular: [40, 0, -40] }),
    )
    expect(back.linear).toEqual([32.767, -32.767, 0])
    expect(back.angular).toEqual([32.767, 0, -32.767])
    close(back.rotation, [0, h, 0, h], 1e-4)
    const turned = { position: [0, 0, 0] as Vec3, rotation: [0.1, -0.7, 0.2, 0.6782] as Quat, ...still }
    const n = Math.hypot(...turned.rotation)
    close(decodeBody(encodeBody(turned)).rotation, turned.rotation.map((x) => x / n), 1e-4)
  })
})

describe('seats', () => {
  it('keys karts by seat number, frees a seat on leave, and gives it to the next joiner', async () => {
    const s = await race()
    join(s, 'a')
    join(s, 'b')
    expect(s.seats).toEqual({ a: 0, b: 1 })
    expect(Object.keys(s.karts)).toEqual(['0', '1'])
    kartWorld.onLeave!(s, playerCtx(s, 'a'))
    join(s, 'c')
    expect(s.seats).toEqual({ b: 1, c: 0 })
    expect(kartOf(s, 'c')!.name).toBe('c')
  })
})

describe('a kart', () => {
  it('at rest stays at rest: no drift, no sinking', async () => {
    const s = await race()
    join(s, 'a')
    tick(s, 60)
    const settled = bodyOf(s, 'a')
    tick(s, 300)
    const later = bodyOf(s, 'a')
    expect(distance(settled.position, later.position)).toBeLessThan(0.001)
    expect(later.position[1]).toBeGreaterThan(0.45)
    expect(upright(later.rotation)).toBeGreaterThan(0.9999)
  })

  it('given throttle moves forward along the track and stays on the ground', async () => {
    const s = await race()
    join(s, 'a')
    tick(s, 30)
    const start = bodyOf(s, 'a')
    drive(s, 'a', { throttle: 1 })
    let lowest = Infinity
    let highest = -Infinity
    for (let i = 0; i < 60; i++) {
      tick(s)
      const b = bodyOf(s, 'a')
      lowest = Math.min(lowest, b.position[1])
      highest = Math.max(highest, b.position[1])
      expect(upright(b.rotation)).toBeGreaterThan(0.99)
    }
    const end = bodyOf(s, 'a')
    expect(end.position[2] - start.position[2]).toBeGreaterThan(15)
    expect(Math.abs(end.position[0] - start.position[0])).toBeLessThan(0.05)
    expect(end.linear[2]).toBeGreaterThan(10)
    expect(highest - lowest).toBeLessThan(0.05)
  })

  it('turns with the steering: +1 to the right, -1 to the left', async () => {
    const turned = async (steer: number) => {
      const s = await race()
      join(s, 'a')
      tick(s, 30)
      drive(s, 'a', { throttle: 1 })
      tick(s, 30)
      const before = yaw(bodyOf(s, 'a').rotation)
      drive(s, 'a', { throttle: 1, steer })
      tick(s, 12)
      return yaw(bodyOf(s, 'a').rotation) - before
    }
    expect(await turned(1)).toBeLessThan(-0.3)
    expect(await turned(-1)).toBeGreaterThan(0.3)
  })

  it('collides with another kart and they separate', async () => {
    const s = await race()
    join(s, 'a')
    join(s, 'b')
    const a = bodyOf(s, 'a')
    kartOf(s, 'b')!.body = encodeBody({
      position: [a.position[0], a.position[1], a.position[2] + 8],
      rotation: [0, 1, 0, 0],
      linear: [0, 0, 0],
      angular: [0, 0, 0],
    })
    tick(s, 15)
    drive(s, 'a', { throttle: 1 })
    drive(s, 'b', { throttle: 1 })
    let closest = Infinity
    let hit = false
    for (let i = 0; i < 90; i++) {
      tick(s)
      const pa = bodyOf(s, 'a')
      const pb = bodyOf(s, 'b')
      closest = Math.min(closest, distance(pa.position, pb.position))
      if (!hit && pa.linear[2] < 0) {
        hit = true
        drive(s, 'a', {})
        drive(s, 'b', {})
      }
    }
    expect(hit).toBe(true)
    expect(closest).toBeGreaterThan(1.6)
    const pa = bodyOf(s, 'a')
    const pb = bodyOf(s, 'b')
    expect(distance(pa.position, pb.position)).toBeGreaterThan(1.9)
    expect(upright(pa.rotation)).toBeGreaterThan(0.9)
    expect(upright(pb.rotation)).toBeGreaterThan(0.9)
  })
})

describe('a crate at rest', () => {
  it('produces no patch once it has settled', async () => {
    const s = await race()
    tick(s, 120)
    const settled = structuredClone(s)
    tick(s, 30)
    expect(diff(settled, s)).toBeUndefined()
  })
})

describe('the JSON is the truth', () => {
  it('a body edited in the JSON is taken over by the simulation', async () => {
    const s = await race()
    join(s, 'a')
    tick(s, 30)
    const settled = bodyOf(s, 'a')
    const moved: Vec3 = [settled.position[0], settled.position[1], settled.position[2] + 20]
    kartOf(s, 'a')!.body = encodeBody({ ...settled, position: moved })
    const prop = decodeBody(s.props[0]!)
    s.props[0] = encodeBody({ ...prop, position: [prop.position[0], prop.position[1] + 2, prop.position[2]] })
    tick(s)
    expect(distance(bodyOf(s, 'a').position, moved)).toBeLessThan(0.01)
    expect(decodeBody(s.props[0]!).position[1]).toBeGreaterThan(prop.position[1] + 1.9)
  })

  it('a world built from the JSON alone continues where the JSON says', async () => {
    const s = await race()
    join(s, 'a')
    tick(s, 30)
    drive(s, 'a', { throttle: 1 })
    tick(s, 30)
    const copy = await race()
    Object.assign(copy, structuredClone({ ...s, world: copy.world }))
    tick(s, 15)
    tick(copy, 15)
    expect(distance(bodyOf(s, 'a').position, bodyOf(copy, 'a').position)).toBeLessThan(0.05)
  })

  it('frees the simulation when the last player leaves and rebuilds it from the JSON on the next tick', async () => {
    const s = await race()
    join(s, 'a')
    tick(s, 30)
    const count = simCount()
    const kept = bodyOf(s, 'a')
    kartWorld.onLeave!(s, { ...playerCtx(s, 'a'), players: ['a'] })
    expect(simCount()).toBe(count - 1)
    await admit(s.world)
    join(s, 'b')
    tick(s)
    expect(simCount()).toBe(count)
    expect(kartOf(s, 'a')).toBeUndefined()
    expect(distance(bodyOf(s, 'b').position, kept.position)).toBeLessThan(0.1)
  })
})

describe('race progress', () => {
  const gates = OVAL.track.checkpoints
  const before = (i: number): Vec3 => {
    const g = gates[i]!
    return [g.position[0] - g.forward[0], 1, g.position[2] - g.forward[2]]
  }
  const after = (i: number): Vec3 => {
    const g = gates[i]!
    return [g.position[0] + g.forward[0], 1, g.position[2] + g.forward[2]]
  }
  const racer = (s: State) => {
    join(s, 'a')
    return kartOf(s, 'a')!
  }
  const pass = (s: State, i: number) => progress(s, kartOf(s, 'a')!, before(i), after(i))

  it('counts gates in order, laps at the start line, and finishes after the last lap', () => {
    const s = raceState(worldId('progress'))
    const k = racer(s)
    pass(s, 0)
    expect(k).toMatchObject({ lap: 1, next: 1, place: 0 })
    for (let lap = 1; lap <= s.laps; lap++) {
      for (let i = 1; i < gates.length; i++) pass(s, i)
      pass(s, 0)
    }
    expect(k).toMatchObject({ lap: s.laps, place: 1, input: { throttle: 0, brake: 1 } })
  })

  it('does not count a skipped gate, nor any gate after it until the skipped one is crossed', () => {
    const s = raceState(worldId('skip'))
    const k = racer(s)
    pass(s, 0)
    pass(s, 2)
    pass(s, 3)
    expect(k).toMatchObject({ lap: 1, next: 1 })
    pass(s, 1)
    pass(s, 2)
    expect(k.next).toBe(3)
  })

  it('does not count a gate crossed backwards or beside it', () => {
    const g = gates[1]!
    expect(crossesGate(g, after(1), before(1))).toBe(false)
    const [sx, , sz] = [g.forward[2], 0, -g.forward[0]]
    const wide = (p: Vec3): Vec3 => [p[0] + sx * (g.halfWidth + 1), p[1], p[2] + sz * (g.halfWidth + 1)]
    expect(crossesGate(g, wide(before(1)), wide(after(1)))).toBe(false)
    expect(crossesGate(g, before(1), after(1))).toBe(true)
  })

  it('places finishers in the order they finish', () => {
    const s = raceState(worldId('places'))
    join(s, 'a')
    join(s, 'b')
    kartOf(s, 'a')!.lap = s.laps
    kartOf(s, 'b')!.lap = s.laps
    progress(s, kartOf(s, 'b')!, before(0), after(0))
    progress(s, kartOf(s, 'a')!, before(0), after(0))
    expect([kartOf(s, 'a')!.place, kartOf(s, 'b')!.place]).toEqual([2, 1])
  })
})
