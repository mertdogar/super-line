import * as React from 'react'
import { useEscapeLayer } from '@/hooks/use-escape-layer'
import { lastInputWasKeyboard } from '@/lib/input-modality'
import { cn } from '@/lib/utils'

/**
 * The shared detail panel: a right-docked, NON-modal inspector — no backdrop, no focus trap — so the
 * table/graph behind it stays live and clicking another row re-targets the open panel (comparative
 * inspection with no close-click between each). Esc closes it; the children own their close buttons.
 * Opened from the keyboard it takes focus; closed with focus inside, it gives focus back to its opener.
 */
export function DetailPanel({
  label,
  onClose,
  placement = 'overlay',
  className,
  children,
}: {
  /** Accessible name. It must identify the entity: a new label means the panel was re-targeted. */
  label: string
  onClose: () => void
  /** `sibling` takes its own width in a flex row instead of covering what is behind it. */
  placement?: 'overlay' | 'sibling'
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const panelRef = React.useRef<HTMLElement>(null)
  useEscapeLayer(onClose)

  // A layout effect, because its cleanup runs while the panel, and the focus inside it, are still in the document.
  React.useLayoutEffect(() => {
    const panel = panelRef.current
    const opener = document.activeElement
    if (lastInputWasKeyboard()) panel?.focus()
    return () => {
      if (panel?.contains(document.activeElement) && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [label])

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-label={label}
      className={cn(
        'w-104 max-w-full overflow-auto border-l bg-card p-4 focus-visible:-outline-offset-2',
        placement === 'overlay' ? 'absolute inset-y-0 right-0 z-10' : 'shrink-0',
        className,
      )}
    >
      {children}
    </section>
  )
}
