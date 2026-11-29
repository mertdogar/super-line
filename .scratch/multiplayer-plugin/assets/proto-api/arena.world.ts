import * as z from 'zod'
import { defineWorld, reject } from './plugin.js'

const vec = z.object({ x: z.number(), y: z.number() })

const player = z.object({
  name: z.string(),
  pos: vec,
  vel: vec,
  input: vec,
  score: z.number(),
})

const state = z.object({
  players: z.record(z.string(), player),
  ball: z.object({ pos: vec, vel: vec }),
  walls: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })),
})

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
  z.object({ type: z.literal('emote'), emote: z.enum(['wave', 'cheer']) }),
])

const message = z.object({ type: z.literal('goal'), by: z.string() })

const profile = z.object({ name: z.string().max(32) })

type State = z.infer<typeof state>
type Vec = z.infer<typeof vec>

const SPEED = 180
const RADIUS = 16
const SIZE = { w: 960, h: 540 }

const spawn = (state: State): Vec => ({ x: SIZE.w / 2, y: 40 + Object.keys(state.players).length * 40 })

const collideWalls = (pos: Vec, _state: State): Vec => ({
  x: Math.min(Math.max(pos.x, RADIUS), SIZE.w - RADIUS),
  y: Math.min(Math.max(pos.y, RADIUS), SIZE.h - RADIUS),
})

const separate = (_a: Vec, _b: Vec): void => {}

export const arena = defineWorld({
  state,
  command,
  message,
  profile,
  tickRate: 30,
  sendRate: 10,
  maxPlayers: 10,

  initialState: () => ({
    players: {},
    ball: { pos: { x: SIZE.w / 2, y: SIZE.h / 2 }, vel: { x: 0, y: 0 } },
    walls: [{ x: 300, y: 200, w: 40, h: 140 }],
  }),

  onJoin(state, { player, profile }) {
    state.players[player] = { name: profile.name, pos: spawn(state), vel: { x: 0, y: 0 }, input: { x: 0, y: 0 }, score: 0 }
  },

  onLeave(state, { player }) {
    delete state.players[player]
  },

  onCommand(state, command, { player, broadcast }) {
    const me = state.players[player]
    if (!me) reject('NOT_SEATED')
    switch (command.type) {
      case 'move':
        me.input = { x: command.x, y: command.y }
        return
      case 'emote':
        if (me.score < 1) reject('LOCKED', 'emotes unlock after your first goal')
        broadcast({ type: 'goal', by: player })
        return
    }
  },

  onTick(state, { dt, broadcast }) {
    const all = Object.values(state.players)
    for (const p of all) {
      p.vel = { x: p.input.x * SPEED, y: p.input.y * SPEED }
      p.pos = collideWalls({ x: p.pos.x + p.vel.x * dt, y: p.pos.y + p.vel.y * dt }, state)
    }
    for (const a of all) for (const b of all) if (a !== b) separate(a.pos, b.pos)
    const ball = state.ball
    ball.pos = collideWalls({ x: ball.pos.x + ball.vel.x * dt, y: ball.pos.y + ball.vel.y * dt }, state)
    ball.vel = { x: ball.vel.x * 0.98, y: ball.vel.y * 0.98 }
    if (ball.pos.x <= RADIUS) broadcast({ type: 'goal', by: 'right' })
  },

  entity: (state, id) => (id === 'ball' ? state.ball.pos : state.players[id]?.pos),
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
