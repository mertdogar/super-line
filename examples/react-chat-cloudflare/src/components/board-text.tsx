import { lazy, Suspense, useRef, useState } from 'react'
import { Shapes } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Board } from '@/contract'
import { splitBoardTokens } from '@/lib/board-mentions'
import { useBoards, useUsers } from '@/lib/chat'

const BoardPreview = lazy(() => import('@/components/board-preview').then((module) => ({ default: module.BoardPreview })))

// A preview opens the drawing, which wakes the org's object. Passing over a mention does not.
const PREVIEW_DELAY_MS = 300

/** A message's text, with each board it mentions as a link. */
export function BoardText({ text, onOpenBoard }: { text: string; onOpenBoard: (id: string) => void }): React.JSX.Element {
  const boards = useBoards()
  return (
    <>
      {splitBoardTokens(text).map((part, index) => {
        if (typeof part === 'string') return part
        const board = boards.find((candidate) => candidate.id === part.boardId)
        if (board) return <BoardMention key={index} board={board} onOpen={() => onOpenBoard(board.id)} />
        return (
          <span key={index} className="text-muted-foreground">
            unknown board
          </span>
        )
      })}
    </>
  )
}

function BoardMention({ board, onOpen }: { board: Board; onOpen: () => void }): React.JSX.Element {
  const author = useUsers().get(board.createdBy)?.displayName ?? 'unknown'
  const [previewing, setPreviewing] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const show = (): void => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setPreviewing(true), PREVIEW_DELAY_MS)
  }
  const hide = (): void => {
    clearTimeout(timer.current)
    setPreviewing(false)
  }
  return (
    <Popover open={previewing}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onPointerEnter={show}
          onPointerLeave={hide}
          onFocus={show}
          onBlur={hide}
          onClick={onOpen}
          className="inline-flex max-w-full items-center gap-1 rounded bg-sky-100 px-1.5 align-bottom font-medium text-sky-900 hover:bg-sky-200"
        >
          <Shapes className="size-3.5 shrink-0" />
          <span className="truncate">{board.title}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        className="pointer-events-none w-80 p-0"
      >
        <div className="h-44">
          <Suspense>
            <BoardPreview boardId={board.id} />
          </Suspense>
        </div>
        <p className="truncate border-t px-3 py-2 text-xs text-muted-foreground">
          Made by {author}, {new Date(board.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
        </p>
      </PopoverContent>
    </Popover>
  )
}
