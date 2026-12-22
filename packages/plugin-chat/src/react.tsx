import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { Contract } from '@super-line/core'
import { useMaybeClient, type RegisteredContract } from '@super-line/react'
import { PRESENCE_LIVE_MS } from './index.js'
import { chatClient } from './client.js'
import type {
  ChannelRowOf,
  ChatClientOptions,
  ChatMember,
  ChatClient,
  ChatLiveStore,
  HistoryCursor,
  MessagePartRowOf,
  MessageRowOf,
  ResourcePresenceRowOf,
  ResourceRowOf,
} from './client.js'

export interface ChatHistoryResult<Message> {
  messages: Message[]
  loadOlder(): Promise<void>
  hasOlder: boolean
  loading: boolean
  error: unknown
}

export interface ChatBinding<C extends Contract> {
  /** Mount near your root with a {@link ChatClient} instance — or `null` for "no session yet" (the hooks idle). */
  ChatProvider: (props: { chat: ChatClient<C> | null; children: ReactNode }) => ReactNode
  /** The chat client from context — for request methods (`send`, `join`, …). Throws while there is none. */
  useChat: () => ChatClient<C>
  /** The chat client, or `null` while there is none — the idle-tolerant accessor every row-hook reads. */
  useMaybeChat: () => ChatClient<C> | null
  /** Live channel directory (re-renders on change; the store re-subscribes on membership changes). */
  useChannels: () => ChannelRowOf<C>[]
  /** Live member list of one channel. `null`/`undefined` channel = the idle state: `[]`, no subscription. */
  useMembers: (channelId: string | null | undefined) => ChatMember<C>[]
  /** Live chronological newest-N message envelopes for one channel. `null`/`undefined` channel = the idle state: `[]`, no subscription. */
  useMessages: (channelId: string | null | undefined, opts?: { limit?: number }) => MessageRowOf<C>[]
  /**
   * Live durable parts for one message. Mount this only while that message needs detailed
   * rendering. `null`/`undefined` for either id = the idle state: `[]`, no subscription.
   */
  useMessageParts: (channelId: string | null | undefined, messageId: string | null | undefined) => MessagePartRowOf<C>[]
  /** The signed-in user: `userId` (null for guests / until resolved) and whether the client's `ready` handshake has landed. */
  useMe: () => { userId: string | null; ready: boolean }
  /**
   * The turn-in-flight signal: true while ANY message in the channel is still `streaming`.
   * Null-tolerant. Derive a custom variant (e.g. bot turns only) from `useMessages` directly.
   */
  useChannelBusy: (channelId: string | null | undefined) => boolean
  /**
   * A live recent window plus explicit keyset pagination for older message envelopes. From the first
   * `loadOlder()` on, every message newer than the loaded pages stays in the list and live, past `liveLimit`.
   */
  useChatHistory: (channelId: string, opts?: { liveLimit?: number; pageSize?: number }) => ChatHistoryResult<MessageRowOf<C>>
  /** Live resource registry of one channel (null-tolerant). Open a row's doc with `@super-line/react`'s own `useDoc(row.collection, row.docId)`. */
  useChannelResources: (channelId: string | null | undefined) => ResourceRowOf<C>[]
  /**
   * Who's-open presence on one resource: announces open on mount, heartbeats every 20s, closes on
   * unmount, and returns the LIVE rows (recency-filtered; a crashed peer's row drops on the next
   * store change or sweep). Pass the registry row (or any `{ kind, collection, docId }`).
   */
  useResourcePresence: (row: { kind: string; collection: string; docId: string }) => ResourcePresenceRowOf<C>[]
}

/**
 * Build the React binding for the chat client: a provider + collection hooks
 * over `useSyncExternalStore`. Each hook owns its store's lifecycle (closed on unmount / channel switch);
 * the re-subscribe-on-membership-change mechanic lives in {@link ChatClient}, not here.
 */
export function createChatHooks<C extends Contract>(): ChatBinding<C> {
  const Ctx = createContext<ChatClient<C> | null>(null)

  function ChatProvider({ chat, children }: { chat: ChatClient<C> | null; children: ReactNode }): ReactNode {
    return <Ctx.Provider value={chat}>{children}</Ctx.Provider>
  }

  function useChat(): ChatClient<C> {
    const chat = useContext(Ctx)
    if (!chat) throw new Error('useChat needs a <ChatProvider> holding a live chat client')
    return chat
  }

  function useMaybeChat(): ChatClient<C> | null {
    return useContext(Ctx)
  }

  const NO_ROWS: never[] = []

  /**
   * Store lifecycle lives in a COMMITTED effect, never in render: a store minted during render is
   * orphaned when React discards that render (StrictMode double-invoke, concurrent interruptions),
   * and a render-memoized store closed by a StrictMode remount leaves the hook subscribed to a dead
   * store. `make: null` = the null-tolerant idle state (no store, stable empty rows).
   */
  function useStoreRows<RowT>(make: (() => ChatLiveStore<RowT>) | null, deps: readonly unknown[]): RowT[] {
    const [store, setStore] = useState<ChatLiveStore<RowT> | null>(null)
    useEffect(() => {
      if (!make) {
        setStore(null)
        return
      }
      const next = make()
      setStore(next)
      return () => {
        next.close()
        setStore((current) => (current === next ? null : current))
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps)
    const subscribe = useCallback((cb: () => void) => (store ? store.subscribe(cb) : () => {}), [store])
    const rows = useCallback(() => (store ? store.rows() : (NO_ROWS as RowT[])), [store])
    return useSyncExternalStore(subscribe, rows, rows)
  }

  function useChannels(): ChannelRowOf<C>[] {
    const chat = useMaybeChat()
    return useStoreRows(chat == null ? null : () => chat.channels(), [chat])
  }

  function useMembers(channelId: string | null | undefined): ChatMember<C>[] {
    const chat = useMaybeChat()
    return useStoreRows(chat == null || channelId == null ? null : () => chat.members(channelId), [chat, channelId])
  }

  function useMessages(channelId: string | null | undefined, opts?: { limit?: number }): MessageRowOf<C>[] {
    const chat = useMaybeChat()
    const limit = opts?.limit
    return useStoreRows(
      chat == null || channelId == null ? null : () => chat.messages(channelId, limit === undefined ? undefined : { limit }),
      [chat, channelId, limit],
    )
  }

  function useMessageParts(
    channelId: string | null | undefined,
    messageId: string | null | undefined,
  ): MessagePartRowOf<C>[] {
    const chat = useMaybeChat()
    return useStoreRows(
      chat == null || channelId == null || messageId == null ? null : () => chat.messageParts(channelId, messageId),
      [chat, channelId, messageId],
    )
  }

  function useMe(): { userId: string | null; ready: boolean } {
    const chat = useMaybeChat()
    const [me, setMe] = useState<{ userId: string | null; ready: boolean }>(() => ({
      userId: chat?.userId ?? null,
      ready: false,
    }))
    useEffect(() => {
      let live = true
      setMe({ userId: chat?.userId ?? null, ready: false })
      if (!chat) return
      chat.ready.then(
        () => live && setMe({ userId: chat.userId, ready: true }),
        () => {},
      )
      return () => {
        live = false
      }
    }, [chat])
    return me
  }

  function useChannelBusy(channelId: string | null | undefined): boolean {
    const messages = useMessages(channelId)
    return messages.some((message) => (message as { status?: string }).status === 'streaming')
  }

  function useChatHistory(
    channelId: string,
    opts?: { liveLimit?: number; pageSize?: number },
  ): ChatHistoryResult<MessageRowOf<C>> {
    const chat = useMaybeChat()
    const liveLimit = opts?.liveLimit
    const pageSize = opts?.pageSize ?? 50
    const live = useMessages(channelId, liveLimit === undefined ? undefined : { limit: liveLimit })
    const [older, setOlder] = useState<MessageRowOf<C>[]>([])
    const [cursor, setCursor] = useState<HistoryCursor>()
    // Where the older pages end. The newest-N window slides away from it, so everything from here on
    // gets a subscription of its own.
    const [pagesEnd, setPagesEnd] = useState<HistoryCursor>()
    const sincePages = useStoreRows(
      chat == null || !pagesEnd ? null : () => chat.messages(channelId, { since: pagesEnd }),
      [chat, channelId, pagesEnd],
    )
    const [hasOlder, setHasOlder] = useState(true)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<unknown>()
    const position = (message: MessageRowOf<C>): { id: string; createdAt: number } =>
      message as unknown as { id: string; createdAt: number }

    // Reset during render, not in an effect: an effect would first paint the new channel with the
    // previous channel's `older` page (a visible flash of the wrong history) before clearing it.
    const resetKey = `${channelId} ${pageSize} ${liveLimit ?? ''}`
    const [prev, setPrev] = useState({ chat, resetKey })
    if (prev.chat !== chat || prev.resetKey !== resetKey) {
      setPrev({ chat, resetKey })
      setOlder([])
      setCursor(undefined)
      setPagesEnd(undefined)
      setHasOlder(true)
      setLoading(false)
      setError(undefined)
    }

    const committed = useRef(prev)
    useEffect(() => {
      committed.current = prev
    }, [prev])

    const oldestLive = live[0] as (MessageRowOf<C> & { createdAt: number; id: string }) | undefined
    const loadOlder = useCallback(async (): Promise<void> => {
      if (loading || !hasOlder || !chat) return
      const before = cursor ?? pagesEnd ?? (oldestLive ? { createdAt: oldestLive.createdAt, id: oldestLive.id } : undefined)
      if (!before) {
        setHasOlder(false)
        return
      }
      setPagesEnd((current) => current ?? before)
      setLoading(true)
      setError(undefined)
      try {
        const page = await chat.history(channelId, { before, limit: pageSize })
        if (committed.current !== prev) return
        setOlder((current) => {
          const byId = new Map([...page.messages, ...current].map((message) => [position(message).id, message]))
          return [...byId.values()].sort(
            (a, b) =>
              position(a).createdAt - position(b).createdAt || position(a).id.localeCompare(position(b).id),
          )
        })
        setCursor(page.nextCursor)
        setHasOlder(page.nextCursor !== undefined)
      } catch (cause) {
        if (committed.current === prev) setError(cause)
      } finally {
        if (committed.current === prev) setLoading(false)
      }
    }, [channelId, chat, cursor, hasOlder, loading, oldestLive?.createdAt, oldestLive?.id, pageSize, pagesEnd, prev])

    const messages = useMemo(() => {
      const byId = new Map([...older, ...live, ...sincePages].map((message) => [position(message).id, message]))
      return [...byId.values()].sort(
        (a, b) => position(a).createdAt - position(b).createdAt || position(a).id.localeCompare(position(b).id),
      )
    }, [live, older, sincePages])

    return { messages, loadOlder, hasOlder: hasOlder && live.length > 0, loading, error }
  }

  function useChannelResources(channelId: string | null | undefined): ResourceRowOf<C>[] {
    const chat = useMaybeChat()
    return useStoreRows(chat == null || channelId == null ? null : () => chat.resources(channelId), [chat, channelId])
  }

  function useResourcePresence(row: { kind: string; collection: string; docId: string }): ResourcePresenceRowOf<C>[] {
    const chat = useMaybeChat()
    const { kind, collection, docId } = row
    useEffect(() => {
      if (!chat) return
      void chat.announceResource(kind, docId, 'open').catch(() => {})
      const beat = setInterval(() => void chat.announceResource(kind, docId, 'heartbeat').catch(() => {}), 20_000)
      return () => {
        clearInterval(beat)
        void chat.announceResource(kind, docId, 'close').catch(() => {})
      }
    }, [chat, kind, docId])
    const rows = useStoreRows(chat == null ? null : () => chat.resourcePresence(collection, docId), [chat, collection, docId])
    const cutoff = Date.now() - PRESENCE_LIVE_MS
    return rows.filter((p) => (p as { heartbeatAt: number }).heartbeatAt > cutoff)
  }

  return {
    ChatProvider,
    useChat,
    useMaybeChat,
    useChannels,
    useMembers,
    useMessages,
    useMessageParts,
    useMe,
    useChannelBusy,
    useChatHistory,
    useChannelResources,
    useResourcePresence,
  }
}

// ── the registered, module-level chat binding (ADR-0026) ─────────────────────────────────────────
//
// Typed by @super-line/react's `Register` — the ONE declaration the app already wrote. The factory
// above stays the escape hatch; this singleton is just its instance #0, wired to the shared context.

// The one chat binding behind the module-level exports below.
const line = createChatHooks<RegisteredContract>()

/**
 * Every re-export below is annotated with an indexed access into this — never left to inference, so
 * `.d.ts` emission keeps `RegisteredContract` lazy and it re-resolves in the consumer's program.
 */
type Chat = ChatBinding<RegisteredContract>

export interface ChatProviderProps extends ChatClientOptions {
  /**
   * Adopt an instance you already own (the provider never closes it). Omit — the default — to
   * AUTO-BUILD: the provider reads the shared client from `@super-line/react`'s context, builds a
   * `chatClient` around it (identity resolves via the omit-→-`whoami` path unless `userId` is passed),
   * closes it when the session swaps or the tree unmounts, and rebuilds for the next session.
   */
  chat?: ChatClient<RegisteredContract>
  children?: ReactNode
}

/**
 * The module-level chat provider: mount it INSIDE `<SuperLineAuthProvider>` (or `<SuperLineProvider>`)
 * with no props, and the hand-written `chatClient` + close-on-unmount + rebuild-on-reauth bridge is
 * gone — a session replacement propagates here through the shared context with no app code.
 */
export function ChatProvider(props: ChatProviderProps): ReactNode {
  const { chat: adopted, children, userId, messageLimit, presenceTimeoutMs } = props
  const client = useMaybeClient()
  const [built, setBuilt] = useState<ChatClient<RegisteredContract> | null>(null)
  // Built in a COMMITTED effect (StrictMode-proof), closed on swap/unmount. Only what we build.
  useEffect(() => {
    if (adopted || !client) {
      setBuilt(null)
      return
    }
    const next = chatClient(client, { userId, messageLimit, presenceTimeoutMs })
    setBuilt(next)
    return () => {
      next.close()
      setBuilt((current) => (current === next ? null : current))
    }
  }, [adopted, client, userId, messageLimit, presenceTimeoutMs])
  return <line.ChatProvider chat={adopted ?? built}>{children}</line.ChatProvider>
}

/** The chat client, or `null` while there is no session — the module-level accessor is maybe-style by design. */
export const useChat: Chat['useMaybeChat'] = line.useMaybeChat
/** Live channel directory. Idle (`[]`) while there is no session. */
export const useChannels: Chat['useChannels'] = line.useChannels
/** Live member list of one channel. Null-tolerant on the id AND the session. */
export const useMembers: Chat['useMembers'] = line.useMembers
/** Live newest-N message envelopes for one channel. Null-tolerant. */
export const useMessages: Chat['useMessages'] = line.useMessages
/** Live durable parts of one message. Null-tolerant on both ids. */
export const useMessageParts: Chat['useMessageParts'] = line.useMessageParts
/** The signed-in user (`userId` null until resolved) and whether the chat handshake landed. */
export const useMe: Chat['useMe'] = line.useMe
/** True while ANY message in the channel is still `streaming`. Null-tolerant. */
export const useChannelBusy: Chat['useChannelBusy'] = line.useChannelBusy
/** A live recent window plus explicit keyset pagination for older envelopes. */
export const useChatHistory: Chat['useChatHistory'] = line.useChatHistory
/** Live resource registry of one channel (null-tolerant). Open a row's doc with `useDoc(row.collection, row.docId)`. */
export const useChannelResources: Chat['useChannelResources'] = line.useChannelResources
/** Who's-open presence on one resource: announces open/heartbeat/close and returns the live rows. */
export const useResourcePresence: Chat['useResourcePresence'] = line.useResourcePresence
