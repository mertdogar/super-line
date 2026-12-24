import { useEffect, useMemo, useRef, useState } from 'react'
import { Shapes, X } from 'lucide-react'
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import '@excalidraw/excalidraw/index.css'
import { ExcalidrawBinding } from 'y-excalidraw'
import { yDocOf } from '@super-line/collections-crdt-memory'
import { useDoc, useMaybeClient } from '@super-line/react'
import { colorFor } from '@/components/document-pane'
import { BOARD_ELEMENTS_FIELD, BOARD_FILES_FIELD, BOARD_KIND, type Channel, type CrdtName } from '@/contract'
import { bridgeAwareness } from '@/lib/awareness'
import { useChannelResources, useMe, useUsers } from '@/lib/chat'

type YDoc = ReturnType<typeof yDocOf>
type Awareness = ReturnType<typeof bridgeAwareness>['awareness']

/** The channel's shared whiteboard, beside its conversation. Synced the way the document is: see `DocumentPane`. */
export function WhiteboardPane({ channel, onClose }: { channel: Channel; onClose: () => void }): React.JSX.Element {
  const resource = useChannelResources(channel.id).find((r) => r.kind === BOARD_KIND)
  return (
    <aside aria-label="Whiteboard" className="flex h-full min-w-0 flex-col bg-background">
      {resource ? (
        <OpenBoard key={resource.docId} channelId={channel.id} collection={resource.collection} docId={resource.docId} title={resource.title} onClose={onClose} />
      ) : (
        <Opening />
      )}
    </aside>
  )
}

const Opening = (): React.JSX.Element => <div className="grid flex-1 place-items-center text-sm text-muted-foreground">Opening…</div>

function OpenBoard({
  channelId,
  collection,
  docId,
  title,
  onClose,
}: {
  channelId: string
  collection: string
  docId: string
  title: string
  onClose: () => void
}): React.JSX.Element {
  const client = useMaybeClient()!
  const me = useMe()
  const name = useUsers().get(me)?.displayName ?? 'someone'
  const { native, ready } = useDoc(collection as CrdtName, docId)

  const shared = useMemo(() => {
    if (!ready || !native) return undefined
    const ydoc = yDocOf({ native: () => native })
    return { ydoc, bridge: bridgeAwareness(client, { channelId, kind: BOARD_KIND }, ydoc, { name, color: colorFor(me) }) }
  }, [ready, native, client, channelId, name, me])
  useEffect(() => () => shared?.bridge.destroy(), [shared])

  if (!shared) return <Opening />
  return (
    <>
      <header className="flex items-center gap-2 border-b px-4 py-2.5 shadow-sm">
        <Shapes className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        <PeerNames awareness={shared.bridge.awareness} />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close whiteboard"
          className="-mr-1 grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </header>
      <Board ydoc={shared.ydoc} awareness={shared.bridge.awareness} />
    </>
  )
}

function Board({ ydoc, awareness }: { ydoc: YDoc; awareness: Awareness }): React.JSX.Element {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  // Excalidraw empties its scene when it finishes loading, which a binding made earlier would sync as a deletion.
  const [loaded, setLoaded] = useState(false)
  const binding = useRef<ExcalidrawBinding | null>(null)

  useEffect(() => {
    if (!api || !loaded) return
    // y-excalidraw is written for Excalidraw 0.17. From 0.18 on, a peer's change goes on my undo stack unless told not to.
    const updateScene: typeof api.updateScene = (scene) => api.updateScene({ ...scene, captureUpdate: CaptureUpdateAction.NEVER })
    const created = new ExcalidrawBinding(
      ydoc.getArray(BOARD_ELEMENTS_FIELD),
      ydoc.getMap(BOARD_FILES_FIELD),
      { ...api, updateScene },
      awareness,
    )
    binding.current = created
    api.scrollToContent()
    return () => {
      binding.current = null
      created.destroy()
    }
  }, [api, loaded, ydoc, awareness])

  return (
    // The library button is hidden: its items would stay on this device.
    <div className="isolate min-h-0 flex-1 [&_.sidebar-trigger]:hidden!" onPointerLeave={() => awareness.setLocalStateField('pointer', null)}>
      <Excalidraw
        excalidrawAPI={setApi}
        onChange={() => setLoaded(true)}
        isCollaborating
        aiEnabled={false}
        onPointerUpdate={(payload) => binding.current?.onPointerUpdate(payload)}
        // Images are off: y-excalidraw stores them in the document, and one photo can pass the 2 MB a document may hold.
        UIOptions={{ tools: { image: false }, canvasActions: { loadScene: false, changeViewBackgroundColor: false } }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
        </MainMenu>
      </Excalidraw>
    </div>
  )
}

function PeerNames({ awareness }: { awareness: Awareness }): React.JSX.Element {
  const read = (): string => [...new Set([...awareness.getStates().values()].flatMap(({ user }) => (user ? [user.name] : [])))].join(', ')
  const [names, setNames] = useState(read)
  useEffect(() => {
    const onChange = (): void => setNames(read())
    onChange()
    awareness.on('change', onChange)
    return () => awareness.off('change', onChange)
  }, [awareness])
  return <span className="truncate text-xs text-muted-foreground">{names}</span>
}
