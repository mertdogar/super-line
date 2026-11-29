import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { multiplayerContract } from './plugin.js'
import { arena } from './arena.world.js'

export const arenaContract = multiplayerContract(arena)

export const contract = defineContract({
  roles: { user: {} },
  plugins: [authContract(), arenaContract],
})
