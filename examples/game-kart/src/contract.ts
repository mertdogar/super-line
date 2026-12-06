import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { kartWorld } from './world.js'

export const kartContract = multiplayerContract(kartWorld)

export const contract = defineContract({
  roles: { user: {} },
  plugins: [authContract(), kartContract],
})
