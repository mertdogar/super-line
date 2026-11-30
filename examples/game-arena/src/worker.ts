import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { SuperLineError } from '@super-line/core'
import { auth } from '@super-line/plugin-auth/server'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { createSuperLineServer } from '@super-line/server'
import { defineWorld } from '@super-line/plugin-multiplayer'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { contract } from './contract.js'
import { arena, layout } from './world.js'

interface Env {
  WORLDS: DurableObjectNamespace
  MAX_PLAYERS?: string
  FRAMES?: string
  OPERATOR_KEY: string
}

// One Durable Object per world, reached by name. It holds that world's accounts too: users sign up per world.
export class WorldNode extends createDurableNode((ctx, env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name')
  const collections = cloudflareCollections(ctx.storage, contract.collections)
  const authKit = auth({ contract, collections, defaultRoles: ['user'] })
  const mp = multiplayer({
    world: env.MAX_PLAYERS ? defineWorld({ ...arena, maxPlayers: Number(env.MAX_PLAYERS) }) : arena,
    onlyWorld: name,
    stats: true,
    frames: env.FRAMES === 'whole' ? 'whole' : 'patch',
    initialState: (world) => ({ ...arena.initialState(), walls: layout(world) }),
    authorize: async ({ joiner }) => {
      if (!joiner.userId) return false
      const user = await authKit.users.get(joiner.userId)
      return user && !user.deletedAt ? { profile: { name: user.displayName } } : false
    },
  })
  const operator = (key: string) => {
    if (key !== env.OPERATOR_KEY) throw new SuperLineError('FORBIDDEN', 'Wrong operator key')
  }
  const srv = createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: authKit.authenticate,
    identify: authKit.identify,
    plugins: [authKit.plugin, mp.plugin],
  })
  srv.implement({
    user: {
      arenaNewLayout: async ({ key }) => {
        operator(key)
        const ok = await mp.worlds.run(name, (s) => {
          s.walls = layout(`${name}:${Date.now()}`)
        })
        return { ok }
      },
      arenaRemove: async ({ key, player, reason }) => {
        operator(key)
        return { ok: await mp.worlds.removeSeat(name, player, { reason }) }
      },
    },
  })
  return srv
}) {}

// Files in ./dist are served before this runs. Only the socket path reaches a world: every request wakes it.
export default {
  fetch: (request, env) => {
    const url = new URL(request.url)
    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 })
    const world = url.searchParams.get('world')
    if (!world) return new Response('Missing ?world=', { status: 400 })
    return routeToNode(request, env.WORLDS, { name: () => world })
  },
} satisfies ExportedHandler<Env>
