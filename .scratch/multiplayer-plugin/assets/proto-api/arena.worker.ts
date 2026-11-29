import { cloudflareCollections } from '@super-line/collections-cloudflare'
import { auth } from '@super-line/plugin-auth/server'
import { createSuperLineServer } from '@super-line/server'
import { createDurableNode, routeToNode } from '@super-line/transport-cloudflare'
import { multiplayer } from './plugin.js'
import { arena } from './arena.world.js'
import { contract } from './arena.contract.js'

interface Env {
  WORLDS: DurableObjectNamespace
}

export class WorldNode extends createDurableNode((ctx, _env: Env, base) => {
  const name = ctx.id.name
  if (name === undefined) throw new Error('WorldNode must be reached by name (getByName / idFromName)')

  const collections = cloudflareCollections(ctx.storage, contract.collections)
  const authKit = auth({ contract, collections, defaultRoles: ['user'] })
  const mp = multiplayer({
    world: arena,
    onlyWorld: name,
    authorize: async ({ joiner }) => {
      if (!joiner.userId) return false
      const user = await authKit.users.get(joiner.userId)
      return user ? { profile: { name: user.displayName } } : false
    },
  })

  return createSuperLineServer(contract, {
    ...base,
    collections,
    authenticate: authKit.authenticate,
    identify: authKit.identify,
    plugins: [authKit.plugin, mp.plugin],
  })
}) {}

export default {
  fetch: (request, env) => {
    const url = new URL(request.url)
    const world = url.searchParams.get('world')
    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 })
    if (!world) return new Response('Missing ?world=', { status: 400 })
    return routeToNode(request, env.WORLDS, { name: () => world })
  },
} satisfies ExportedHandler<Env>
