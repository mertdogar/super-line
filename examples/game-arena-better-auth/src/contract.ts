import { defineContract } from '@super-line/core'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { arena } from './world.js'

export const arenaContract = multiplayerContract(arena)

export const contract = defineContract({
  roles: { user: {} },
  plugins: [arenaContract],
})
