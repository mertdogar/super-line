import { describe, expect, it } from 'vitest'
import {
  ARENA,
  BALL_RADIUS,
  BORDER,
  CENTRE,
  PLAYER_RADIUS,
  SPAWNS,
  SPEED,
  arena,
  kick,
  layout,
  pushOutOfWall,
  separate,
  spawnPoint,
  step,
} from '../src/world.js'
import type { Player, State } from '../src/world.js'

const dt = 1 / 30
const at = (x: number, y: number, ix = 0, iy = 0): Player => ({ name: 'p', x, y, ix, iy })
const pillar = { x: 7, y: 4, w: 1, h: 5 }
const world = (players: Record<string, Player>, ball = { x: 16, y: 9, vx: 0, vy: 0 }): State => ({
  players,
  ball,
  walls: [...BORDER, pillar],
})
const run = (s: State, ticks: number) => {
  for (let i = 0; i < ticks; i++) step(s, dt)
}

describe('pushOutOfWall', () => {
  const wall = { x: 10, y: 10, w: 4, h: 2 }

  it('leaves a circle that does not touch the wall alone', () => {
    const c = { x: 8, y: 11 }
    expect(pushOutOfWall(c, 1, wall)).toBeUndefined()
    expect(c).toEqual({ x: 8, y: 11 })
  })

  it('pushes a circle overlapping a side back to touching it', () => {
    const c = { x: 9.5, y: 11 }
    expect(pushOutOfWall(c, 1, wall)).toEqual({ x: -1, y: 0 })
    expect(c).toEqual({ x: 9, y: 11 })
  })

  it('pushes a circle overlapping a corner out diagonally', () => {
    const c = { x: 9.6, y: 9.6 }
    pushOutOfWall(c, 1, wall)
    expect(Math.hypot(c.x - 10, c.y - 10)).toBeCloseTo(1)
    expect(c.x).toBeCloseTo(c.y)
  })

  it('pushes a circle whose centre is inside out through the nearest side', () => {
    const c = { x: 12, y: 11.8 }
    expect(pushOutOfWall(c, 0.5, wall)).toEqual({ x: 0, y: 1 })
    expect(c.y).toBeCloseTo(12.5)
  })
})

describe('layout', () => {
  it('gives the same walls for the same seed and different walls for another', () => {
    expect(layout('lobby')).toEqual(layout('lobby'))
    expect(layout('lobby')).not.toEqual(layout('other'))
  })

  it('keeps the border and adds interior walls', () => {
    const walls = layout('lobby')
    expect(walls.slice(0, BORDER.length)).toEqual(BORDER)
    expect(walls.length).toBeGreaterThan(BORDER.length + 6)
  })

  it('keeps every spawn point and the centre clear', () => {
    for (const seed of ['lobby', 'other', 'a', 'b', 'lobby:1', '']) {
      for (const w of layout(seed).slice(BORDER.length)) {
        for (const p of [CENTRE, ...SPAWNS]) expect(pushOutOfWall({ ...p }, 2, w)).toBeUndefined()
      }
    }
  })
})

describe('separate', () => {
  it('moves two overlapping characters apart by half the overlap each', () => {
    const a = { x: 0, y: 0 }
    const b = { x: 1, y: 0 }
    separate(a, b, 0.6)
    expect(a.x).toBeCloseTo(-0.1)
    expect(b.x).toBeCloseTo(1.1)
  })

  it('splits two characters on the same spot', () => {
    const a = { x: 5, y: 5 }
    const b = { x: 5, y: 5 }
    separate(a, b, 0.6)
    expect(b.x - a.x).toBeCloseTo(1.2)
  })
})

describe('step', () => {
  it('moves a character at its speed, diagonals no faster', () => {
    const s = world({ a: at(10, 9, 1, 0), b: at(10, 3, 1, 1) })
    step(s, dt)
    expect(s.players.a!.x).toBeCloseTo(10 + SPEED * dt)
    expect(Math.hypot(s.players.b!.x - 10, s.players.b!.y - 3)).toBeCloseTo(SPEED * dt)
  })

  it('stops a character at a wall', () => {
    const s = world({ a: at(3, 6, 1, 0) })
    run(s, 60)
    expect(s.players.a!.x).toBeCloseTo(7 - PLAYER_RADIUS)
  })

  it('keeps every character inside the arena', () => {
    const s = world({ a: at(2, 2, -1, -1), b: at(30, 16, 1, 1) })
    run(s, 90)
    for (const p of Object.values(s.players)) {
      expect(p.x).toBeGreaterThanOrEqual(0.5 + PLAYER_RADIUS - 1e-9)
      expect(p.y).toBeGreaterThanOrEqual(0.5 + PLAYER_RADIUS - 1e-9)
      expect(p.x).toBeLessThanOrEqual(ARENA.w - 0.5 - PLAYER_RADIUS + 1e-9)
      expect(p.y).toBeLessThanOrEqual(ARENA.h - 0.5 - PLAYER_RADIUS + 1e-9)
    }
  })

  it('does not let two characters walk through each other', () => {
    const s = world({ a: at(10, 9, 1, 0), b: at(14, 9, -1, 0) })
    run(s, 60)
    expect(s.players.b!.x - s.players.a!.x).toBeGreaterThanOrEqual(PLAYER_RADIUS * 2 - 1e-9)
  })

  it('a character walking into the ball pushes it ahead', () => {
    const s = world({ a: at(12, 9, 1, 0) })
    run(s, 30)
    expect(s.ball.x).toBeGreaterThan(s.players.a!.x + PLAYER_RADIUS)
    expect(s.ball.vx).toBeGreaterThan(0)
    expect(Math.abs(s.ball.y - 9)).toBeLessThan(1e-9)
  })

  it('the ball rolls on, slows down and stops', () => {
    const s = world({}, { x: 16, y: 6, vx: 4, vy: 0 })
    run(s, 15)
    expect(s.ball.x).toBeGreaterThan(17)
    run(s, 600)
    expect(s.ball).toMatchObject({ vx: 0, vy: 0 })
  })

  it('the ball bounces off a wall', () => {
    const s = world({}, { x: 30, y: 6, vx: 10, vy: 0 })
    run(s, 10)
    expect(s.ball.vx).toBeLessThan(0)
    expect(s.ball.x).toBeLessThanOrEqual(ARENA.w - 0.5 - BALL_RADIUS + 1e-9)
  })

  it('is the same on server and client: one state stepped twice gives the same result', () => {
    const a = world({ a: at(12, 9, 1, 0.5), b: at(20, 9, -1, 0) })
    const b = structuredClone(a)
    run(a, 45)
    run(b, 45)
    expect(a).toEqual(b)
  })
})

describe('kick', () => {
  it('moves a ball out of a standing character without launching it', () => {
    const b = { x: 10.5, y: 9, vx: 0, vy: 0 }
    kick(at(10, 9), b)
    expect(b.x).toBeCloseTo(10 + PLAYER_RADIUS + BALL_RADIUS)
    expect(b.vx).toBe(0)
  })
})

describe('the world definition', () => {
  const ctx = { tick: 0, now: 0, predicting: false, players: [], send() {}, broadcast() {} }

  it('spawns joiners apart and off the walls', () => {
    const s = { ...arena.initialState(), walls: layout('lobby') }
    for (const id of ['a', 'b', 'c', 'd', 'e']) arena.onJoin!(s, { ...ctx, player: id, profile: { name: id } })
    const ps = Object.values(s.players)
    for (const p of ps) for (const w of s.walls) expect(pushOutOfWall({ ...p }, PLAYER_RADIUS, w)).toBeUndefined()
    for (const p of ps) for (const q of ps) if (p !== q) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(1.2)
    expect(spawnPoint(s)).toBeDefined()
  })

  it('a command sets the input, leave removes the character', () => {
    const s = arena.initialState()
    arena.onJoin!(s, { ...ctx, player: 'a', profile: { name: 'Ada' } })
    arena.onCommand(s, { x: 1, y: -1 }, { ...ctx, player: 'a', profile: { name: 'Ada' } })
    expect(s.players.a).toMatchObject({ name: 'Ada', ix: 1, iy: -1 })
    arena.onLeave!(s, { ...ctx, player: 'a', profile: { name: 'Ada' } })
    expect(s.players).toEqual({})
  })

  it('draws the ball and characters by id', () => {
    const s = world({ a: at(3, 4) })
    expect(arena.entity!(s, 'ball')).toEqual({ x: 16, y: 9 })
    expect(arena.entity!(s, 'a')).toEqual({ x: 3, y: 4 })
    expect(arena.entity!(s, 'nobody')).toBeUndefined()
    expect(arena.lerp!({ x: 0, y: 0 }, { x: 2, y: 4 }, 0.5)).toEqual({ x: 1, y: 2 })
  })
})
