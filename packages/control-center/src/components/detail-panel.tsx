import * as React from 'react'
import { PanelResizeHandle } from '@/components/panel-resize-handle'
import { useEscapeLayer } from '@/hooks/use-escape-layer'
import { lastInputWasKeyboard } from '@/lib/input-modality'
import { fitPanelWidth, savedPanelWidth } from '@/lib/panel-width'
import { cn } from '@/lib/utils'

/**
 * The shared detail panel: the last item of a flex row, a NON-modal inspector — no backdrop, no focus trap — so the
 * table/graph beside it stays live and clicking another row re-targets the open panel (comparative
 * inspection with no close-click between each). Esc closes it; the children own their close buttons.
 * Opened from the keyboard it takes focus; closed with focus inside, it gives focus back to its opener.
 * Its width is dragged at the left edge, and is one saved width for every panel.
 */
export function DetailPanel({
  label,
  onClose,
  fill = false,
  children,
}: {
  /** Accessible name. It must identify the entity: a new label means the panel was re-targeted. */
  label: string
  onClose: () => void
  /** Take the width that is left in the row instead of the saved one. */
  fill?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const frameRef = React.useRef<HTMLDivElement>(null)
  const panelRef = React.useRef<HTMLElement>(null)
  const [preferredWidth, setPreferredWidth] = React.useState(savedPanelWidth)
  const [availableWidth, setAvailableWidth] = React.useState(Infinity)
  const width = fitPanelWidth(preferredWidth, availableWidth)
  useEscapeLayer(onClose)

  React.useLayoutEffect(() => {
    const row = frameRef.current?.parentElement
    if (!row) return
    const measure = (): void => setAvailableWidth(row.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [])

  // A layout effect, because its cleanup runs while the panel, and the focus inside it, are still in the document.
  React.useLayoutEffect(() => {
    const frame = frameRef.current
    const opener = document.activeElement
    if (lastInputWasKeyboard()) panelRef.current?.focus()
    return () => {
      if (frame?.contains(document.activeElement) && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [label])

  return (
    <div
      ref={frameRef}
      style={fill ? undefined : { width }}
      className={cn(
        'relative flex max-w-full border-l bg-card',
        fill ? 'min-w-0 flex-1' : 'shrink-0',
      )}
    >
      {fill ? null : (
        <PanelResizeHandle width={width} availableWidth={availableWidth} onResize={setPreferredWidth} />
      )}
      <section
        ref={panelRef}
        tabIndex={-1}
        aria-label={label}
        className="min-w-0 flex-1 overflow-auto p-4 focus-visible:-outline-offset-2"
      >
        {children}
      </section>
    </div>
  )
}
