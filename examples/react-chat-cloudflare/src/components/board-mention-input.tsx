import { useRef, useState, type ComponentProps } from 'react'
import { flushSync } from 'react-dom'
import { Plus, Shapes } from 'lucide-react'
import { useClient } from '@super-line/react'
import { ChatInput } from '@/components/ui/chat/chat-input'
import { openMention } from '@/lib/board-mentions'
import { useBoards } from '@/lib/chat'
import { cn } from '@/lib/utils'

const MAX_MATCHES = 5
const MAX_TITLE = 100

type BoardMentionInputProps = Omit<ComponentProps<typeof ChatInput>, 'value' | 'onChange' | 'onSelect' | 'onSubmit' | 'ref'> & {
  value: string
  onValueChange: (value: string) => void
  /** Enter, when it does not pick a board. */
  onSubmit: () => void
}

/** The message box. Typing `@` lists the boards, and offers to create one with the title typed so far. */
export function BoardMentionInput({ value, onValueChange, onSubmit, onKeyDown, ...props }: BoardMentionInputProps): React.JSX.Element {
  const client = useClient()
  const boards = useBoards()
  const input = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [chosen, setChosen] = useState<number | null>(null)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const mention = openMention(value.slice(0, caret), boards)
  const query = mention?.query.toLowerCase() ?? ''
  const matches = mention ? boards.filter((board) => board.title.toLowerCase().includes(query)).slice(0, MAX_MATCHES) : []
  const newTitle = mention?.query.trim() ?? ''
  const options = [...matches.map((board) => board.title), ...(newTitle && newTitle.length <= MAX_TITLE ? [newTitle] : [])]
  const open = mention !== null && mention.start !== dismissedAt && options.length > 0
  // Creating a board has to be chosen: "@sam can you look" is a message, and Enter must send it.
  const active = chosen ?? (matches.length > 0 ? 0 : -1)

  const pick = (index: number): void => {
    if (!mention) return
    const title = options[index]!
    const before = `${value.slice(0, mention.start)}@${title} `
    flushSync(() => {
      onValueChange(before + value.slice(caret).replace(/^ /, ''))
      setCaret(before.length)
      setChosen(null)
      setProblem(null)
    })
    input.current?.focus()
    input.current?.setSelectionRange(before.length, before.length)
    if (index < matches.length) return
    // Until the board exists its title is plain text, so close the list for this mention.
    setDismissedAt(mention.start)
    client?.createBoard({ title }).catch((error: unknown) => setProblem(error instanceof Error ? error.message : 'The board was not created'))
  }

  return (
    <div className="relative min-w-0 flex-1">
      {problem && (
        <p role="alert" className="px-3 text-sm text-destructive">
          {problem}
        </p>
      )}
      {open && (
        <div role="listbox" aria-label="Boards" className="absolute bottom-full left-0 z-20 mb-2 w-80 max-w-full rounded-md border bg-popover p-1 shadow-md">
          {options.map((title, index) => {
            const creates = index >= matches.length
            const Icon = creates ? Plus : Shapes
            return (
              <button
                key={creates ? 'create' : matches[index]!.id}
                type="button"
                role="option"
                aria-selected={index === active}
                onPointerMove={() => setChosen(index)}
                onPointerDown={(e) => e.preventDefault()} // keeps the caret in the text
                onClick={() => pick(index)}
                className={cn('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm', index === active && 'bg-muted')}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate font-medium">{creates ? `Create board “${title}”` : title}</span>
              </button>
            )
          })}
        </div>
      )}
      <ChatInput
        {...props}
        ref={input}
        value={value}
        onChange={(e) => {
          onValueChange(e.target.value)
          setCaret(e.target.selectionStart)
          setChosen(null)
          if (!e.target.value.includes('@')) setDismissedAt(null)
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            setChosen(active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length)
          } else if (open && active >= 0 && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) {
            e.preventDefault()
            pick(active)
          } else if (open && e.key === 'Escape') {
            setDismissedAt(mention.start)
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            onSubmit()
          } else onKeyDown?.(e)
        }}
      />
    </div>
  )
}
