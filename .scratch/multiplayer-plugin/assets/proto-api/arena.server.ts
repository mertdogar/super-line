import http from 'node:http'
import { createSuperLineServer } from '@super-line/server'
import { memoryCollections } from '@super-line/collections-memory'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { auth } from '@super-line/plugin-auth/server'
import { multiplayer } from './plugin.js'
import { arena } from './arena.world.js'
import { contract } from './arena.contract.js'

const httpServer = http.createServer()
const collections = memoryCollections()

const authKit = auth({ contract, collections, defaultRoles: ['user'] })

const mp = multiplayer({
  world: arena,
  onlyWorld: null,
  authorize: async ({ joiner }) => {
    if (!joiner.userId) return false
    const user = await authKit.users.get(joiner.userId)
    if (!user || user.deletedAt) return false
    return { profile: { name: user.displayName } }
  },
})

export const server = createSuperLineServer(contract, {
  nodeKey: 'game-arena',
  transports: [webSocketServerTransport({ server: httpServer, path: '/ws' })],
  collections,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin, mp.plugin],
})

httpServer.listen(8787)

export async function adminTour(): Promise<void> {
  for (const w of await mp.worlds.list()) console.log(w.id, w.seats.length, w.live ? 'ticking' : 'asleep')
  const lobby = await mp.worlds.get('lobby')
  if (lobby) console.log(lobby.tick, Object.keys(lobby.state.players), lobby.state.ball.pos.x)
  await mp.worlds.delete('lobby')
}
