import * as React from 'react'
import { useEscapeLayer } from '@/hooks/use-escape-layer'
import { cn } from '@/lib/utils'

/** Spread on the `<button>` that opens the popover. */
export interface PopoverTriggerProps {
  ref: React.RefObject<HTMLButtonElement>
  type: 'button'
  onClick: () => void
  'aria-expanded': boolean
  'aria-haspopup': 'dialog'
  'aria-controls': string | undefined
}

/**
 * A button with a panel below it. Esc closes it and returns focus to the button; a click or focus moving
 * outside closes it. `children` may be a function that receives `close`, for content that closes on a choice.
 */
export function Popover({
  label,
  trigger,
  align = 'left',
  className,
  children,
}: {
  /** Accessible name of the panel. */
  label: string
  trigger: (props: PopoverTriggerProps) => React.ReactNode
  align?: 'left' | 'right'
  className?: string
  children: React.ReactNode | ((close: () => void) => React.ReactNode)
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const containerRef = React.useRef<HTMLDivElement>(null)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const panelId = React.useId()

  const close = (): void => {
    setOpen(false)
    triggerRef.current?.focus()
  }
  useEscapeLayer(close, open)

  React.useEffect(() => {
    if (!open) return
    const onOutside = (event: Event): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('focusin', onOutside)
    return () => {
      document.removeEventListener('mousedown', onOutside, true)
      document.removeEventListener('focusin', onOutside)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative">
      {trigger({
        ref: triggerRef,
        type: 'button',
        onClick: () => setOpen((wasOpen) => !wasOpen),
        'aria-expanded': open,
        'aria-haspopup': 'dialog',
        'aria-controls': open ? panelId : undefined,
      })}
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className={cn(
            'absolute z-20 mt-1 rounded-md border bg-popover p-1 text-popover-foreground',
            align === 'right' ? 'right-0' : 'left-0',
            className,
          )}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      ) : null}
    </div>
  )
}
