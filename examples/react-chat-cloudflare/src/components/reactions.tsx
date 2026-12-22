import { SmilePlus } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { REACTION_EMOJI, type Reaction, type ReactionEmoji } from '@/contract'
import { cn } from '@/lib/utils'

/** The emoji under a message, one button each, in the order they were first used. */
export function ReactionBar({
  reactions,
  myUserId,
  nameOf,
  onReact,
}: {
  reactions: Reaction[]
  myUserId: string
  nameOf: (id: string) => string
  onReact: (emoji: ReactionEmoji, on: boolean) => void
}): React.JSX.Element | null {
  if (reactions.length === 0) return null
  const userIdsByEmoji = new Map<ReactionEmoji, string[]>()
  for (const { emoji, userId } of reactions) userIdsByEmoji.set(emoji, [...(userIdsByEmoji.get(emoji) ?? []), userId])

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {[...userIdsByEmoji].map(([emoji, userIds]) => {
        const mine = userIds.includes(myUserId)
        const names = userIds.map((userId) => (userId === myUserId ? 'You' : nameOf(userId))).join(', ')
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => onReact(emoji, !mine)}
            aria-pressed={mine}
            aria-label={`${emoji} ${userIds.length}: ${names}`}
            title={names}
            className={cn(
              'flex h-6 items-center gap-1 rounded-full border px-2 text-xs font-medium',
              mine
                ? 'border-sidebar-active bg-sidebar-active/10 text-sidebar-active'
                : 'bg-muted text-muted-foreground hover:border-muted-foreground/50',
            )}
          >
            <span className="text-sm leading-none">{emoji}</span>
            {userIds.length}
          </button>
        )
      })}
    </div>
  )
}

export function ReactionPicker({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (emoji: ReactionEmoji) => void
}): React.JSX.Element {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label="Add reaction"
        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <SmilePlus className="h-3.5 w-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Pick a reaction" className="grid grid-cols-6 gap-0.5">
        {REACTION_EMOJI.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={`React with ${emoji}`}
            onClick={() => {
              onPick(emoji)
              onOpenChange(false)
            }}
            className="grid h-8 w-8 place-items-center rounded text-lg hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          >
            {emoji}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
