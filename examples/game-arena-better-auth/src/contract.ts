import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { userPresenceSchema, userSchema } from '@super-line/plugin-auth'
import { chatContract } from '@super-line/plugin-chat'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)

export const contract = defineContract({
  // plugin-chat reads names from `users` and presence from `userPresence`. Better Auth owns the accounts, so this
  // contract declares the two collections with plugin-auth's schemas instead of merging authContract().
  collections: {
    users: { schema: userSchema, key: 'id' },
    userPresence: { schema: userPresenceSchema, key: 'userId' },
  },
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
  plugins: [chatContract({ content: z.string().trim().min(1).max(280) }), arenaContract],
})
