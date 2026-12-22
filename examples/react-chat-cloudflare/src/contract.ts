import * as z from 'zod'
import { defineContract, type CrdtCollectionName, type RowOf } from '@super-line/core'
import { userPresenceSchema, userSchema } from '@super-line/plugin-auth'
import { chatContract } from '@super-line/plugin-chat'

/**
 * The contract one org's node serves. The chat model — channels, memberships, messages, channel documents — comes
 * from `@super-line/plugin-chat`. Accounts and orgs are not here: Better Auth keeps them in D1.
 */
export const chat = defineContract({
  collections: {
    // plugin-chat reads names from `users` and presence from `userPresence`. Better Auth owns the accounts, so this
    // contract declares the two collections with plugin-auth's schemas instead of merging authContract().
    users: { schema: userSchema, key: 'id' },
    userPresence: { schema: userPresenceSchema, key: 'userId' },
    // The per-channel document. Its text lives in a native Yjs root beside the described one, so the schema is empty
    // and there is nothing to validate per keystroke. Its title and author are on plugin-chat's `resources` row.
    notes: { schema: z.object({}), crdt: { mode: 'document', validate: false } },
  },
  shared: {
    serverToClient: {
      /** Someone's caret or selection in a channel's document. Never stored, never replayed to a late joiner. */
      awareness: { payload: z.object({ channelId: z.string(), update: z.string() }) },
    },
  },
  roles: {
    user: {
      clientToServer: {
        /** Publish my caret to everyone in this channel's document. `update` is base64. */
        awarenessUpdate: {
          input: z.object({ channelId: z.string(), update: z.string() }),
          output: z.object({ ok: z.boolean() }),
        },
      },
    },
  },
  plugins: [chatContract({ content: z.string().trim().min(1).max(4000) })],
})

export type User = RowOf<typeof chat, 'users'>
export type Channel = RowOf<typeof chat, 'channels'>
export type Membership = RowOf<typeof chat, 'memberships'>
export type Message = RowOf<typeof chat, 'messages'>
export type UserPresence = RowOf<typeof chat, 'userPresence'>

/** The CRDT collections this contract declares — what `useDoc` accepts as a name. */
export type CrdtName = CrdtCollectionName<typeof chat>

/** The resource kind, and the Yjs root the editor binds to. Server and client must agree on both. */
export const NOTE_KIND = 'note'
export const NOTE_FIELD = 'body'
