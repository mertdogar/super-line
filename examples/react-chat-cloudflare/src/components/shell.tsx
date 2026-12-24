import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useClient } from '@super-line/react'
import { ChannelView } from '@/components/channel-view'
import { DocumentPane } from '@/components/document-pane'
import { Sidebar } from '@/components/sidebar'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import type { Org } from '@/lib/auth'
import { useBoardAddress } from '@/lib/board-address'
import { freeTitle } from '@/lib/board-mentions'
import { useBoards, useChannels, useMe, useMyMemberships } from '@/lib/chat'
import { cn } from '@/lib/utils'

// Excalidraw is large, so it is loaded when a board opens.
const BoardView = lazy(() => import('@/components/board-view').then((module) => ({ default: module.BoardView })))

export function Shell({ org, orgs }: { org: Org; orgs: Org[] }): React.JSX.Element {
  const me = useMe()
  // Every channel I can see: public ones + private ones I belong to (the plugin's read policy).
  const channels = useChannels()
  const myMemberships = useMyMemberships()
  const joinedIds = useMemo(() => myMemberships.map((m) => m.channelId), [myMemberships])

  const [activeId, setActiveId] = useState<string | null>(null)
  // mobile: the sidebar is an off-canvas drawer (hamburger in the channel header opens it)
  const [navOpen, setNavOpen] = useState(false)
  // Closed by default: an open document re-announces its caret every 15 seconds, and each one wakes the org's
  // Durable Object. A chat left idle lets the object hibernate.
  const [docOpen, setDocOpen] = useState(false)
  // A board has an address of its own, so it can be linked to and the browser's Back leaves it.
  const [boardId, openBoard] = useBoardAddress()
  const client = useClient()
  const boards = useBoards()
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const openChannel = (id: string, messageId: string | null = null): void => {
    openBoard(null)
    setActiveId(id)
    setHighlightId(messageId)
    setNavOpen(false)
  }
  const selectBoard = useCallback(
    (id: string): void => {
      openBoard(id)
      setNavOpen(false)
    },
    [openBoard],
  )
  const createBoard = (): void =>
    void client
      ?.createBoard({ title: freeTitle(boards) })
      .then(({ id }) => selectBoard(id))
      .catch((error: unknown) => console.error('creating a board failed', error))
  // default to the first channel once the directory arrives
  const active = channels.find((c) => c.id === activeId) ?? channels[0]
  useEffect(() => {
    if (!activeId && active) setActiveId(active.id)
  }, [activeId, active])

  const isMember = active ? joinedIds.includes(active.id) : false

  return (
    <div className="flex h-full">
      {navOpen && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" aria-hidden onClick={() => setNavOpen(false)} />}
      <div
        className={cn(
          'fixed inset-y-0 left-0 z-40 transition-transform md:static md:z-auto md:translate-x-0',
          navOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
        )}
      >
        <Sidebar
          org={org}
          orgs={orgs}
          channels={channels}
          joined={joinedIds}
          activeId={boardId ? null : (active?.id ?? null)}
          onSelect={openChannel}
          activeBoardId={boardId}
          onSelectBoard={selectBoard}
          onCreateBoard={createBoard}
        />
      </div>
      {boardId ? (
        <Suspense>
          <BoardView key={boardId} boardId={boardId} onOpenNav={() => setNavOpen(true)} onOpenMessage={openChannel} />
        </Suspense>
      ) : active ? (
        // The conversation and the channel's document, side by side: two consistency models on one connection.
        // Messages are rows — validated, queryable, last-writer-wins. The document is a CRDT, whose text merges per
        // character. Both are `collection(…)`, and neither knows about the other.
        //
        // Side by side needs room, and a developer running this with DevTools docked has less of it than
        // it looks. So the pane is toggled rather than dropped below a breakpoint — wide enough and both
        // columns show; otherwise the pane takes the column while it is open. A pane that silently
        // disappears at some window width is indistinguishable from one that is broken.
        <ResizablePanelGroup
          className={cn('min-w-0 flex-1', docOpen && 'max-lg:[&>#conversation]:hidden! max-lg:[&>[data-separator]]:hidden!')}
        >
          <ResizablePanel id="conversation" minSize="26rem" className="flex">
            <ChannelView
              key={active.id}
              myUserId={me}
              channel={active}
              isMember={isMember}
              onOpenNav={() => setNavOpen(true)}
              docOpen={docOpen}
              onToggleDoc={() => setDocOpen(!docOpen)}
              highlightId={highlightId}
              onOpenBoard={selectBoard}
            />
          </ResizablePanel>
          {docOpen && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel id="pane" defaultSize="38%" minSize="22rem">
                <DocumentPane key={active.id} channel={active} isMember={isMember} onClose={() => setDocOpen(false)} />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      ) : (
        <div className="grid flex-1 place-items-center bg-background text-sm text-muted-foreground">No channels yet.</div>
      )}
    </div>
  )
}
