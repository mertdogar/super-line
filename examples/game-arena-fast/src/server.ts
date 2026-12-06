import http from 'node:http'
import { enableSuperLineLogging } from '@super-line/core'
import { memoryCollections } from '@super-line/collections-memory'
import { cloudflareFastPath } from '@super-line/multiplayer-cloudflare'
import { auth } from '@super-line/plugin-auth/server'
import { defineWorld } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { contract } from './contract.js'
import { arena, layout } from './world.js'

enableSuperLineLogging({ level: 'warning' })

const port = Number(process.env.PORT ?? 8080)
const maxPlayers = Number(process.env.MAX_PLAYERS ?? arena.maxPlayers)
const appId = process.env.REALTIME_SFU_APP_ID
const token = process.env.REALTIME_SFU_BEARER_TOKEN

// The SFU credentials stay in this process. Without them the worlds run exactly as they would with no fast path.
const fastPath = appId && token ? cloudflareFastPath({ appId, token }) : undefined

const httpServer = http.createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404).end()
})

// Accounts and worlds live in memory: a restart (or a new Container) starts with neither.
const collections = memoryCollections()
const authKit = auth({ contract, collections, defaultRoles: ['user'] })
const mp = multiplayer({
  world: maxPlayers === arena.maxPlayers ? arena : defineWorld({ ...arena, maxPlayers }),
  // Every world in one process: a socket may join any of them.
  onlyWorld: null,
  stats: true,
  frames: 'patch',
  ...(fastPath ? { fastPath } : {}),
  initialState: (world) => ({ ...arena.initialState(), walls: layout(world) }),
  authorize: async ({ joiner }) => {
    if (!joiner.userId) return false
    const user = await authKit.users.get(joiner.userId)
    return user && !user.deletedAt ? { profile: { name: user.displayName } } : false
  },
})

const srv = createSuperLineServer(contract, {
  nodeKey: 'game-arena-fast',
  transports: [webSocketServerTransport({ server: httpServer, path: '/ws' })],
  collections,
  authenticate: authKit.authenticate,
  identify: authKit.identify,
  plugins: [authKit.plugin, mp.plugin],
})

httpServer.listen(port, () => {
  console.log(`game-arena-fast: worlds on ws://localhost:${port}/ws, up to ${maxPlayers} players each`)
  console.log(
    fastPath
      ? 'fast path: on (Cloudflare Realtime SFU)'
      : 'fast path: OFF, REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN are not set; frames and commands use the WebSocket only',
  )
})

let stopping = false
const stop = async (signal: string): Promise<void> => {
  if (stopping) return
  stopping = true
  console.log(`${signal}: closing`)
  await srv.close()
  await fastPath?.close()
  httpServer.close()
  process.exit(0)
}
process.on('SIGTERM', () => void stop('SIGTERM'))
process.on('SIGINT', () => void stop('SIGINT'))
