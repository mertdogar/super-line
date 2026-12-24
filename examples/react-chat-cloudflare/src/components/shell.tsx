import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChannelView } from '@/components/channel-view'
import { DocumentPane } from '@/components/document-pane'
import { Sidebar } from '@/components/sidebar'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import type { Org } from '@/lib/auth'
import { useChannels, useMe, useMyMemberships } from '@/lib/chat'
import { cn } from '@/lib/utils'

// Excalidraw is large, so it is loaded when a board opens.
const WhiteboardPane = lazy(() => import('@/components/whiteboard-pane').then((module) => ({ default: module.WhiteboardPane })))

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
  const [pane, setPane] = useState<'doc' | 'board' | null>(null)
  const togglePane = (next: 'doc' | 'board'): void => setPane((open) => (open === next ? null : next))
  // default to the first channel once the directory arrives
  const active = channels.find((c) => c.id === activeId) ?? channels[0]
  useEffect(() => {
    if (!activeId && active) setActiveId(active.id)
  }, [activeId, active])

  const isMember = active ? joinedIds.includes(active.id) : false
  const closePane = (): void => setPane(null)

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
          activeId={active?.id ?? ''}
          onSelect={(id) => {
            setActiveId(id)
            setNavOpen(false)
          }}
        />
      </div>
      {active ? (
        // The conversation and the channel's document or whiteboard, side by side: two consistency models on one
        // connection. Messages are rows — validated, queryable, last-writer-wins. The other two are CRDTs: a
        // document's text merges per character, a whiteboard's drawing per shape. All are `collection(…)`, and none
        // knows about the others.
        //
        // Side by side needs room, and a developer running this with DevTools docked has less of it than
        // it looks. So the pane is toggled rather than dropped below a breakpoint — wide enough and both
        // columns show; otherwise the pane takes the column while it is open. A pane that silently
        // disappears at some window width is indistinguishable from one that is broken.
        <ResizablePanelGroup
          className={cn('min-w-0 flex-1', pane && 'max-lg:[&>#conversation]:hidden! max-lg:[&>[data-separator]]:hidden!')}
        >
          <ResizablePanel id="conversation" minSize="26rem" className="flex">
            <ChannelView
              key={active.id}
              myUserId={me}
              channel={active}
              isMember={isMember}
              onOpenNav={() => setNavOpen(true)}
              docOpen={pane === 'doc'}
              onToggleDoc={() => togglePane('doc')}
              boardOpen={pane === 'board'}
              onToggleBoard={() => togglePane('board')}
            />
          </ResizablePanel>
          {pane && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel id="pane" defaultSize="38%" minSize="22rem">
                {pane === 'doc' ? (
                  <DocumentPane key={`doc-${active.id}`} channel={active} isMember={isMember} onClose={closePane} />
                ) : (
                  isMember && (
                    <Suspense>
                      <WhiteboardPane key={`board-${active.id}`} channel={active} onClose={closePane} />
                    </Suspense>
                  )
                )}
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
