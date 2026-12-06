// The manual real-SFU check for the Unity client: a plugin-multiplayer world on a WebSocket server, with the Cloudflare
// fast path's server half. Kept out of `pnpm test:unity` because it needs credentials and the network.
//
//   REALTIME_SFU_APP_ID=… REALTIME_SFU_BEARER_TOKEN=… pnpm exec tsx e2e.ts     (from unity/test-server; port 8791)
//
// Then enter Play mode in unity/spike/UnitySpike with the `e2e` scene flag set (see Assets/Spike/FastPathE2E.cs).

import { createServer } from 'node:http'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { defineWorld, multiplayerContract } from '@super-line/plugin-multiplayer'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { cloudflareFastPath } from '../../packages/multiplayer-cloudflare/src/index.js'

const appId = process.env.REALTIME_SFU_APP_ID
const token = process.env.REALTIME_SFU_BEARER_TOKEN
if (!appId || !token) throw new Error('Set REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN')

const handled: Record<string, number[]> = {}
const arena = defineWorld({
  state: z.object({ players: z.record(z.string(), z.object({ x: z.number() })), ticks: z.number() }),
  command: z.object({ type: z.literal('move'), dx: z.number(), id: z.number() }),
  tickRate: 20,
  sendRate: 20,
  maxPlayers: 16,
  initialState: () => ({ players: {}, ticks: 0 }),
  fast: () => true,
  onJoin(state, { player }) {
    state.players[player] = { x: 0 }
  },
  onLeave(state, { player }) {
    delete state.players[player]
  },
  onCommand(state, command, { player, predicting }) {
    if (!predicting) (handled[player] ??= []).push(command.id)
    state.players[player]!.x += command.dx
  },
  onTick(state) {
    state.ticks++
  },
})

const fast = cloudflareFastPath({ appId, token })
const app = defineContract({
  roles: { user: { clientToServer: { handled: { input: z.null(), output: z.array(z.number()) } } } },
  plugins: [multiplayerContract(arena)],
})
const kit = multiplayer({ world: arena, onlyWorld: null, authorize: () => true, stats: true, fastPath: fast })
const http = createServer()
const srv = createSuperLineServer(app, {
  transports: [webSocketServerTransport({ server: http })],
  collections: memoryCollections(),
  authenticate: (h) => ({ role: 'user' as const, ctx: { user: h.query.user ?? 'anon' } }),
  identify: (conn) => (conn.ctx as { user: string }).user,
  plugins: [kit.plugin],
})
srv.implement({ user: { handled: (_input, ctx) => handled[(ctx as { user: string }).user] ?? [] } })
await srv.ready
http.listen(Number(process.env.PORT ?? 8791), () => console.log(`READY ${(http.address() as { port: number }).port}`))

const stop = async () => {
  await fast.close()
  await srv.close()
  http.close()
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
