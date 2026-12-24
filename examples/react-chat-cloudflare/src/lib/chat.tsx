import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { eq, like } from '@super-line/core'
import { useCollection } from '@super-line/react'
import { ChatProvider as PluginChatProvider, useChat as useMaybeChat } from '@super-line/plugin-chat/react'
import type { ChatClient } from '@super-line/plugin-chat/client'
import type { Board, chat, Membership, Message, Reaction, User, UserPresence } from '@/contract'
import { boardToken } from '@/lib/board-mentions'

// The plugin's registered module-level hooks, re-exported so components have one import site beside
// the app-level extras below.
export { useChannels, useMembers, useMessages, useChannelResources } from '@super-line/plugin-chat/react'

/** The chat client for request methods (send/join/…). Panes only mount inside the authed provider, so a missing client is a wiring bug — throw, don't null-check at every call site. */
export function useChat(): ChatClient<typeof chat> {
  const chatCli = useMaybeChat()
  if (!chatCli) throw new Error('useChat outside the authed <ChatProvider> subtree')
  return chatCli
}

interface ChatExtra {
  me: string
  orgId: string
  /** userId → user row, from the public directory (author names + deactivated badges). */
  users: Map<string, User>
  /** my membership rows across all channels (own rows are a STABLE read filter — never goes deaf). */
  myMemberships: Membership[]
  /** Every board of the org, by title. */
  boards: Board[]
  /** userIds with a socket open to this org right now. */
  online: Set<string>
}
const ExtraCtx = createContext<ChatExtra | null>(null)

/**
 * App-level chat wiring. The plugin's ChatProvider AUTO-BUILDS its chatClient from the shared context
 * — nothing to construct here; the app only adds its own reads (users
 * directory, live presence, my memberships) over the registered `useCollection`.
 */
export function ChatProvider({ me, orgId, children }: { me: string; orgId: string; children: ReactNode }): ReactNode {
  const { rows: users } = useCollection('users')
  const myQuery = useMemo(() => ({ filter: eq('userId', me) }), [me])
  const { rows: boardRows } = useCollection('boards')
  const boards = useMemo(() => [...boardRows].sort((a, b) => a.title.localeCompare(b.title)), [boardRows])
  const { rows: myMemberships } = useCollection('memberships', myQuery)
  // The org's node writes a row on every connect and disconnect. It hears no heartbeat between events, so an open
  // connection is the whole online signal: there is no recency to check.
  const { rows: presence } = useCollection('userPresence')
  const online = useMemo(
    () => new Set((presence as UserPresence[]).filter((p) => p.connectedAt !== null).map((p) => p.userId)),
    [presence],
  )

  const usersMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users])
  const extra = useMemo<ChatExtra>(() => ({ me, orgId, users: usersMap, myMemberships, boards, online }), [me, orgId, usersMap, myMemberships, boards, online])

  return (
    <PluginChatProvider userId={me} presenceTimeoutMs={Infinity}>
      <WhenChatReady>
        <ExtraCtx.Provider value={extra}>{children}</ExtraCtx.Provider>
      </WhenChatReady>
    </PluginChatProvider>
  )
}

/** The plugin builds its chat client in an effect, so the first authed render has none yet. */
function WhenChatReady({ children }: { children: ReactNode }): ReactNode {
  return useMaybeChat() ? children : null
}

function useExtra(): ChatExtra {
  const ctx = useContext(ExtraCtx)
  if (!ctx) throw new Error('useExtra must be used inside <ChatProvider>')
  return ctx
}

export const useMe = (): string => useExtra().me
export const useOrgId = (): string => useExtra().orgId
export const useUsers = (): Map<string, User> => useExtra().users
export const useMyMemberships = (): Membership[] => useExtra().myMemberships
export const useBoards = (): Board[] => useExtra().boards
export const useOnline = (): Set<string> => useExtra().online

/** My membership role in a channel, or undefined if I'm not a member. */
export function useMyRole(channelId: string): Membership['role'] | undefined {
  const mine = useMyMemberships()
  return mine.find((m) => m.channelId === channelId)?.role
}

/** messageId → its reactions, oldest first. Mount it for a member: the server decides what you may read when it starts. */
export function useReactions(channelId: string): Map<string, Reaction[]> {
  const query = useMemo(() => ({ filter: eq('channelId', channelId) }), [channelId])
  const { rows } = useCollection('reactions', query)
  return useMemo(() => {
    const byMessage = new Map<string, Reaction[]>()
    for (const reaction of [...rows].sort((a, b) => a.createdAt - b.createdAt))
      byMessage.set(reaction.messageId, [...(byMessage.get(reaction.messageId) ?? []), reaction])
    return byMessage
  }, [rows])
}

const MENTION_LIMIT = 50

/** The latest messages that mention a board, newest first, from the channels I am in. */
export function useBoardMentions(boardId: string): Message[] {
  const query = useMemo(
    () => ({
      filter: like('content.text', `%${boardToken(boardId)}%`),
      orderBy: [{ field: 'createdAt', dir: 'desc' as const }],
      limit: MENTION_LIMIT,
    }),
    [boardId],
  )
  const { rows } = useCollection('messages', query)
  return useMemo(() => [...(rows as Message[])].sort((a, b) => b.createdAt - a.createdAt), [rows])
}
