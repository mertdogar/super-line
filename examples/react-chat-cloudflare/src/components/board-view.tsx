import { useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Menu, Shapes } from 'lucide-react'
import { CaptureUpdateAction, Excalidraw, MainMenu } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import '@excalidraw/excalidraw/index.css'
import { ExcalidrawBinding } from 'y-excalidraw'
import { yDocOf } from '@super-line/collections-crdt-memory'
import { useDoc, useMaybeClient } from '@super-line/react'
import { colorFor } from '@/components/document-pane'
import { Button } from '@/components/ui/button'
import { BOARD_ELEMENTS_FIELD, BOARD_FILES_FIELD, BOARD_KIND, type Board } from '@/contract'
import { bridgeAwareness } from '@/lib/awareness'
import { splitBoardTokens } from '@/lib/board-mentions'
import { useBoardMentions, useBoards, useChannels, useMe, useUsers } from '@/lib/chat'

type YDoc = ReturnType<typeof yDocOf>
type Awareness = ReturnType<typeof bridgeAwareness>['awareness']

/** One board in the main column, beside the messages that mention it. */
export function BoardView({
  boardId,
  onOpenNav,
  onOpenMessage,
}: {
  boardId: string
  onOpenNav: () => void
  onOpenMessage: (channelId: string, messageId: string) => void
}): React.JSX.Element {
  const client = useMaybeClient()!
  const me = useMe()
  const name = useUsers().get(me)?.displayName ?? 'someone'
  const board = useBoards().find((candidate) => candidate.id === boardId)
  const { native, ready, error } = useDoc('boardDrawings', boardId)

  const shared = useMemo(() => {
    if (!ready || !native) return undefined
    const ydoc = yDocOf({ native: () => native })
    return { ydoc, bridge: bridgeAwareness(client, { kind: BOARD_KIND, id: boardId }, ydoc, { name, color: colorFor(me) }) }
  }, [ready, native, client, boardId, name, me])
  useEffect(() => () => shared?.bridge.destroy(), [shared])

  return (
    <section aria-label="Board" className="flex min-w-0 flex-1 flex-col bg-background">
      <header className="flex items-center gap-2 border-b px-4 py-3 shadow-sm">
        <button
          type="button"
          onClick={onOpenNav}
          aria-label="Open channel list"
          className="-ml-1 grid h-8 w-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <Shapes className="h-5 w-5 shrink-0 text-muted-foreground" />
        {board && <BoardTitle key={board.title} board={board} />}
        {shared && <PeerNames awareness={shared.bridge.awareness} />}
        <CopyLink />
      </header>
      <div className="flex min-h-0 flex-1">
        {shared ? (
          <Drawing ydoc={shared.ydoc} awareness={shared.bridge.awareness} />
        ) : (
          <div className="grid flex-1 place-items-center text-sm text-muted-foreground">{error ? 'This board does not exist.' : 'Opening…'}</div>
        )}
        {board && <Mentions board={board} onOpenMessage={onOpenMessage} />}
      </div>
    </section>
  )
}

function BoardTitle({ board }: { board: Board }): React.JSX.Element {
  const client = useMaybeClient()!
  const [title, setTitle] = useState(board.title)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    const next = title.trim()
    setProblem(null)
    if (!next || next === board.title) return setTitle(board.title)
    try {
      await client.renameBoard({ id: board.id, title: next })
    } catch (error) {
      setTitle(board.title)
      setProblem(error instanceof Error ? error.message : 'The board was not renamed')
    }
  }
  return (
    <>
      <input
        aria-label="Board title"
        value={title}
        maxLength={100}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        className="min-w-0 flex-1 truncate rounded bg-transparent px-1 font-bold hover:bg-muted focus:bg-muted focus:outline-none"
      />
      {problem && (
        <span role="alert" className="truncate text-sm text-destructive">
          {problem}
        </span>
      )}
    </>
  )
}

function CopyLink(): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={() => void navigator.clipboard.writeText(location.href).then(() => setCopied(true))}>
      <Link2 className="h-4 w-4" /> {copied ? 'Copied' : 'Copy link'}
    </Button>
  )
}

function Mentions({ board, onOpenMessage }: { board: Board; onOpenMessage: (channelId: string, messageId: string) => void }): React.JSX.Element {
  const boards = useBoards()
  const users = useUsers()
  const channels = useChannels()
  const mentions = useBoardMentions(board.id)
  return (
    <aside aria-label="Mentions" className="w-72 shrink-0 overflow-y-auto border-l p-4 max-lg:hidden">
      <h3 className="mb-3 text-sm font-semibold">Mentioned in</h3>
      {mentions.length === 0 && <p className="text-sm text-muted-foreground">None of your channels yet. Type @{board.title} in one.</p>}
      {mentions.map((message) => (
        <button
          key={message.id}
          type="button"
          onClick={() => onOpenMessage(message.channelId, message.id)}
          className="-mx-2 mb-1 block w-[calc(100%+1rem)] rounded-md p-2 text-left hover:bg-muted"
        >
          <span className="block truncate text-xs text-muted-foreground">
            #{channels.find((channel) => channel.id === message.channelId)?.name} · {users.get(message.authorId)?.displayName ?? 'unknown'},{' '}
            {new Date(message.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </span>
          <span className="line-clamp-3 text-sm break-words">
            {splitBoardTokens(message.content?.text ?? '').map((part, index) =>
              typeof part === 'string' ? (
                part
              ) : (
                <strong key={index} className="font-semibold">
                  {boards.find((candidate) => candidate.id === part.boardId)?.title}
                </strong>
              ),
            )}
          </span>
        </button>
      ))}
    </aside>
  )
}

function Drawing({ ydoc, awareness }: { ydoc: YDoc; awareness: Awareness }): React.JSX.Element {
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
    <div className="isolate min-w-0 flex-1 [&_.sidebar-trigger]:hidden!" onPointerLeave={() => awareness.setLocalStateField('pointer', null)}>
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
