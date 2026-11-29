import { SuperLineError } from '@super-line/core'
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { authClient } from '@super-line/plugin-auth/client'
import { multiplayerClient } from './plugin.js'
import type { World } from './plugin.js'
import { arenaContract, contract } from './arena.contract.js'

const WORLD = 'lobby'
const url = `ws://localhost:8787/ws?world=${encodeURIComponent(WORLD)}`

const auth = authClient({
  authedRole: 'user',
  connect: ({ role, params }) =>
    createSuperLineClient(contract, {
      role: role === 'guest' ? 'guest' : 'user',
      params,
      transport: webSocketClientTransport({ url }),
    }),
})

let bound: typeof auth.client | undefined
let world: World<typeof arenaContract.world> | undefined

async function bind(): Promise<void> {
  const client = auth.client
  if (client === bound) return
  bound = client
  world = undefined
  const mp = multiplayerClient(client, arenaContract)
  try {
    const joined = await mp.join(WORLD)
    if (bound !== client) return void joined.leave()
    world = joined
    joined.on('closed', ({ reason }) => console.log('left the world:', reason))
    joined.on('message', (m) => console.log('goal by', m.by))
  } catch (err) {
    if (err instanceof SuperLineError && err.code === 'FORBIDDEN') console.log('sign in to play')
    else throw err
  }
}

auth.subscribe((state) => {
  if (state.pending) return
  void bind()
})
void auth.ready.then(bind)

export async function signUp(email: string, password: string, displayName: string): Promise<void> {
  await auth.signUp({ email, password, displayName })
}

export async function signIn(email: string, password: string): Promise<void> {
  await auth.signIn({ email, password })
  if (auth.state.error) console.warn(auth.state.error.reason)
}

export async function signOut(): Promise<void> {
  await world?.leave()
  world = undefined
  await auth.signOut()
}

export function frame(): void {
  if (!world) return
  const me = world.predicted.players[world.seat]
  const ball = world.at('ball')
  if (me && ball) console.log(auth.state.displayName, me.pos.x, me.pos.y, 'ball', ball.x, ball.y)
}

export async function move(x: number, y: number): Promise<void> {
  const result = await world?.send({ type: 'move', x, y })
  if (result && !result.applied) console.warn(result.code)
}
