import * as z from 'zod'
import { defineWorld } from '@super-line/plugin-multiplayer'

export const ARENA = { w: 32, h: 18 }
export const PLAYER_RADIUS = 0.6
export const BALL_RADIUS = 0.45
export const SPEED = 7
const BALL_FRICTION = 0.97
const BALL_BOUNCE = 0.8
const KICK = 1.3

export interface Wall {
  x: number
  y: number
  w: number
  h: number
}

export const BORDER: readonly Wall[] = [
  { x: 0, y: -0.5, w: ARENA.w, h: 1 },
  { x: 0, y: ARENA.h - 0.5, w: ARENA.w, h: 1 },
  { x: -0.5, y: 0, w: 1, h: ARENA.h },
  { x: ARENA.w - 0.5, y: 0, w: 1, h: ARENA.h },
]

const rect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
const player = z.object({ name: z.string(), x: z.number(), y: z.number(), ix: z.number(), iy: z.number() })
const ball = z.object({ x: z.number(), y: z.number(), vx: z.number(), vy: z.number() })
const state = z.object({ players: z.record(z.string(), player), ball, walls: z.array(rect) })
const command = z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) })
const profile = z.object({ name: z.string().max(64) })

export type State = z.infer<typeof state>
export type Player = z.infer<typeof player>
export type Ball = z.infer<typeof ball>
export interface Point {
  x: number
  y: number
}

export const SPAWNS: readonly Point[] = [
  { x: 3, y: 3 },
  { x: 29, y: 15 },
  { x: 29, y: 3 },
  { x: 3, y: 15 },
  { x: 11, y: 9 },
  { x: 21, y: 9 },
  { x: 16, y: 3 },
  { x: 16, y: 11 },
  { x: 11, y: 3 },
  { x: 21, y: 15 },
]

export const CENTRE: Point = { x: ARENA.w / 2, y: ARENA.h / 2 }
const CLEARANCE = 2
const INTERIOR_WALLS = 12

/** The border plus interior walls placed from `seed`: the same seed always gives the same arena. */
export function layout(seed: string): Wall[] {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619)
  const random = () => {
    hash = (hash + 0x6d2b79f5) | 0
    let t = Math.imul(hash ^ (hash >>> 15), 1 | hash)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const walls: Wall[] = []
  const clear = [CENTRE, ...SPAWNS]
  for (let tries = 0; walls.length < INTERIOR_WALLS && tries < 500; tries++) {
    const long = 2 + Math.floor(random() * 5)
    const across = random() < 0.5
    const w = across ? long : 1
    const h = across ? 1 : long
    const candidate = {
      x: 1 + Math.floor(random() * (ARENA.w - 2 - w)),
      y: 1 + Math.floor(random() * (ARENA.h - 2 - h)),
      w,
      h,
    }
    const apart = walls.every(
      (o) =>
        o.x > candidate.x + w + 1 ||
        candidate.x > o.x + o.w + 1 ||
        o.y > candidate.y + h + 1 ||
        candidate.y > o.y + o.h + 1,
    )
    if (apart && clear.every((p) => !pushOutOfWall({ ...p }, CLEARANCE, candidate))) walls.push(candidate)
  }
  return [...BORDER, ...walls]
}

export function spawnPoint(s: State): Point {
  const taken = Object.values(s.players)
  const free = SPAWNS.find((p) => taken.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > PLAYER_RADIUS * 2))
  return { ...(free ?? SPAWNS[taken.length % SPAWNS.length]!) }
}

/** Push a circle out of a rectangle. Returns the push direction when they touched, else undefined. */
export function pushOutOfWall(c: Point, r: number, wall: Wall): Point | undefined {
  const nearX = Math.min(Math.max(c.x, wall.x), wall.x + wall.w)
  const nearY = Math.min(Math.max(c.y, wall.y), wall.y + wall.h)
  const dx = c.x - nearX
  const dy = c.y - nearY
  const d = Math.hypot(dx, dy)
  if (d >= r) return undefined
  if (d > 0) {
    c.x = nearX + (dx / d) * r
    c.y = nearY + (dy / d) * r
    return { x: dx / d, y: dy / d }
  }
  const exits = [
    { d: c.x - wall.x, n: { x: -1, y: 0 } },
    { d: wall.x + wall.w - c.x, n: { x: 1, y: 0 } },
    { d: c.y - wall.y, n: { x: 0, y: -1 } },
    { d: wall.y + wall.h - c.y, n: { x: 0, y: 1 } },
  ]
  const exit = exits.reduce((a, b) => (b.d < a.d ? b : a))
  c.x += exit.n.x * (exit.d + r)
  c.y += exit.n.y * (exit.d + r)
  return exit.n
}

/** Move two overlapping circles of radius `r` apart, half each. */
export function separate(a: Point, b: Point, r: number): void {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const d = Math.hypot(dx, dy)
  if (d >= r * 2) return
  const nx = d > 0 ? dx / d : 1
  const ny = d > 0 ? dy / d : 0
  const half = (r * 2 - d) / 2
  a.x -= nx * half
  a.y -= ny * half
  b.x += nx * half
  b.y += ny * half
}

/** A player touching the ball moves it out of the way and kicks it along the line between them. */
export function kick(p: Player, b: Ball): void {
  const dx = b.x - p.x
  const dy = b.y - p.y
  const d = Math.hypot(dx, dy)
  const reach = PLAYER_RADIUS + BALL_RADIUS
  if (d >= reach) return
  const nx = d > 0 ? dx / d : 1
  const ny = d > 0 ? dy / d : 0
  b.x = p.x + nx * reach
  b.y = p.y + ny * reach
  const v = velocity(p)
  const push = Math.max(0, v.x * nx + v.y * ny) * KICK
  const along = b.vx * nx + b.vy * ny
  if (along < push) {
    b.vx += nx * (push - along)
    b.vy += ny * (push - along)
  }
}

export function velocity(p: Player): Point {
  const len = Math.hypot(p.ix, p.iy)
  if (len === 0) return { x: 0, y: 0 }
  const scale = SPEED / Math.max(1, len)
  return { x: p.ix * scale, y: p.iy * scale }
}

export function step(s: State, dt: number): void {
  const ids = Object.keys(s.players).sort()
  const players = ids.map((id) => s.players[id]!)
  for (const p of players) {
    const v = velocity(p)
    p.x += v.x * dt
    p.y += v.y * dt
  }
  for (let i = 0; i < players.length; i++)
    for (let j = i + 1; j < players.length; j++) separate(players[i]!, players[j]!, PLAYER_RADIUS)
  for (const p of players) for (const wall of s.walls) pushOutOfWall(p, PLAYER_RADIUS, wall)

  const b = s.ball
  for (const p of players) kick(p, b)
  b.x += b.vx * dt
  b.y += b.vy * dt
  for (const wall of s.walls) {
    const n = pushOutOfWall(b, BALL_RADIUS, wall)
    if (!n) continue
    const into = b.vx * n.x + b.vy * n.y
    if (into < 0) {
      b.vx -= (1 + BALL_BOUNCE) * into * n.x
      b.vy -= (1 + BALL_BOUNCE) * into * n.y
    }
  }
  b.vx *= BALL_FRICTION
  b.vy *= BALL_FRICTION
  if (Math.hypot(b.vx, b.vy) < 0.01) b.vx = b.vy = 0
}

export const arena = defineWorld({
  state,
  command,
  profile,
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 10,

  initialState: () => ({ players: {}, ball: { ...CENTRE, vx: 0, vy: 0 }, walls: [...BORDER] }),

  // The only command is the walking direction, which is worthless once a newer one exists: with a fast path up it
  // travels lossily and is confirmed by the next frame instead of a reply.
  fast: () => true,

  onJoin(s, { player: id, profile: p }) {
    s.players[id] = { name: p.name, ...spawnPoint(s), ix: 0, iy: 0 }
  },

  onLeave(s, { player: id }) {
    delete s.players[id]
  },

  onCommand(s, input, { player: id }) {
    const me = s.players[id]
    if (!me) return
    me.ix = input.x
    me.iy = input.y
  },

  onTick(s, { dt }) {
    step(s, dt)
  },

  entity: (s, id): Point | undefined => {
    const e = id === 'ball' ? s.ball : s.players[id]
    return e && { x: e.x, y: e.y }
  },
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
