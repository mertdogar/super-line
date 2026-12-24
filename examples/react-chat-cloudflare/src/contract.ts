import * as z from 'zod'
import { defineContract, type CrdtCollectionName, type RowOf } from '@super-line/core'
import { userPresenceSchema, userSchema } from '@super-line/plugin-auth'
import { chatContract } from '@super-line/plugin-chat'

/** What the picker offers, and all the server accepts. */
export const REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '😮', '😢', '🙏', '👀', '✅', '🔥', '🚀', '💯'] as const

const reactionSchema = z.object({
  id: z.string(), // reactionId(…), so one person cannot add the same emoji twice
  channelId: z.string(), // copied from the message, because the read policy filters on it
  messageId: z.string(),
  userId: z.string(),
  emoji: z.enum(REACTION_EMOJI),
  createdAt: z.number(),
})

export const reactionId = (messageId: string, userId: string, emoji: string): string => `${messageId}:${userId}:${emoji}`

export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_ATTACHMENTS = 10

/** A file as a message carries it. The bytes are in R2; `/api/files/<id>?org=<id>` serves them. */
export const attachmentSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200),
  type: z.string().min(1).max(200),
  size: z.number().int().min(0).max(MAX_FILE_BYTES),
})

/** An uploaded file. `messageId` is null until a message carries it. */
const fileSchema = attachmentSchema.extend({
  channelId: z.string(),
  uploaderId: z.string(),
  messageId: z.string().nullable(),
  createdAt: z.number(),
})

/** A message is text, files, or both. */
const messageContentSchema = z
  .object({ text: z.string().trim().max(4000), attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS) })
  .refine(({ text, attachments }) => text.length > 0 || attachments.length > 0, 'A message needs text or a file')

/** The kinds of shared drawing and text, and the Yjs roots each editor binds to. Server and client must agree on both. */
export const NOTE_KIND = 'note'
export const NOTE_FIELD = 'body'
export const BOARD_KIND = 'board'
export const BOARD_ELEMENTS_FIELD = 'board'
export const BOARD_FILES_FIELD = 'files'

/** A board belongs to the organization, not to a channel. A message mentions it by id: see `lib/board-mentions.ts`. */
const boardSchema = z.object({
  id: z.string(), // also the id of its drawing
  title: z.string().trim().min(1).max(100),
  createdBy: z.string(),
  createdAt: z.number(),
})

/** `id` is the channel of a document, or the board. */
const awarenessSchema = z.object({ kind: z.enum([NOTE_KIND, BOARD_KIND]), id: z.string(), update: z.string() })
export type SharedKind = z.infer<typeof awarenessSchema>['kind']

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
    // A board is a row, for its title, and a drawing under the same id. The drawing lives in a native Yjs root, like
    // the document's text.
    boards: { schema: boardSchema, key: 'id' },
    boardDrawings: { schema: z.object({}), crdt: { mode: 'document', validate: false } },
    reactions: { schema: reactionSchema, key: 'id' },
    // Which file belongs to which channel and message. Only the server reads it; no policy opens it to clients.
    files: { schema: fileSchema, key: 'id' },
  },
  shared: {
    serverToClient: {
      /** Someone's caret, pointer or selection in a channel's document or on a board. Never stored, never replayed to a late joiner. */
      awareness: { payload: awarenessSchema },
    },
  },
  roles: {
    user: {
      clientToServer: {
        /** Publish my caret or pointer to everyone in the same document or board. `update` is base64. */
        awarenessUpdate: {
          input: awarenessSchema,
          output: z.object({ ok: z.boolean() }),
        },
        /** Titles are unique, because a message mentions a board by its title. */
        createBoard: { input: z.object({ title: boardSchema.shape.title }), output: z.object({ id: z.string() }) },
        renameBoard: { input: boardSchema.pick({ id: true, title: true }), output: z.object({ ok: z.boolean() }) },
        /** Add my reaction to a message, or take it back. */
        react: {
          input: z.object({ messageId: z.string(), emoji: z.enum(REACTION_EMOJI), on: z.boolean() }),
          output: z.object({ ok: z.boolean() }),
        },
      },
    },
  },
  plugins: [chatContract({ content: messageContentSchema })],
})

export type User = RowOf<typeof chat, 'users'>
export type Channel = RowOf<typeof chat, 'channels'>
export type Membership = RowOf<typeof chat, 'memberships'>
export type Message = RowOf<typeof chat, 'messages'>
export type UserPresence = RowOf<typeof chat, 'userPresence'>
export type Reaction = RowOf<typeof chat, 'reactions'>
export type ReactionEmoji = Reaction['emoji']
export type Board = RowOf<typeof chat, 'boards'>
export type Attachment = z.infer<typeof attachmentSchema>
export type StoredFile = RowOf<typeof chat, 'files'>
export type MessageContent = z.infer<typeof messageContentSchema>

/** The CRDT collections this contract declares — what `useDoc` accepts as a name. */
export type CrdtName = CrdtCollectionName<typeof chat>
