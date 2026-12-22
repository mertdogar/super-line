import { and, eq, gte, lt } from '@super-line/core'
import type { Expr } from '@super-line/core'

/**
 * One message's parts. Part rows are stored as JSON, where `messageId` has no index, so the filter also bounds the
 * primary key: every `${messageId}:${idx}` sorts from `${messageId}:` up to `${messageId};`, the character after `:`.
 */
export const partsOfMessage = (messageId: string): Expr =>
  and(eq('messageId', messageId), gte('id', `${messageId}:`), lt('id', `${messageId};`))
