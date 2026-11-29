import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)

export const contract = defineContract({
  roles: { user: {} },
  plugins: [authContract(), arenaContract],
})
