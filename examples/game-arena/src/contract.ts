import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)

export const contract = defineContract({
  roles: {
    user: {
      clientToServer: {
        arenaNewLayout: { input: z.object({ key: z.string() }), output: z.object({ ok: z.boolean() }) },
        arenaRemove: {
          input: z.object({ key: z.string(), player: z.string(), reason: z.string().max(200).optional() }),
          output: z.object({ ok: z.boolean() }),
        },
      },
    },
  },
  plugins: [authContract(), arenaContract],
})
