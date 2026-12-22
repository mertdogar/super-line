import * as React from 'react'
import { PanelResizeHandle } from '@/components/panel-resize-handle'
import { useEscapeLayer } from '@/hooks/use-escape-layer'
import { lastInputWasKeyboard } from '@/lib/input-modality'
import { fitPanelWidth, savedPanelWidth } from '@/lib/panel-width'
import { cn } from '@/lib/utils'

/**
 * The shared detail panel: a right-docked, NON-modal inspector — no backdrop, no focus trap — so the
 * table/graph behind it stays live and clicking another row re-targets the open panel (comparative
 * inspection with no close-click between each). Esc closes it; the children own their close buttons.
 * Opened from the keyboard it takes focus; closed with focus inside, it gives focus back to its opener.
 * Its width is dragged at the left edge, and is one saved width for every panel.
 */
export function DetailPanel({
  label,
  onClose,
  placement = 'overlay',
  children,
}: {
  /** Accessible name. It must identify the entity: a new label means the panel was re-targeted. */
  label: string
  onClose: () => void
  /** In a flex row, `sibling` takes its own width and `fill` the width that is left. `overlay` covers what is behind it. */
  placement?: 'overlay' | 'sibling' | 'fill'
  children: React.ReactNode
}): React.JSX.Element {
  const frameRef = React.useRef<HTMLDivElement>(null)
  const panelRef = React.useRef<HTMLElement>(null)
  const [preferredWidth, setPreferredWidth] = React.useState(savedPanelWidth)
  const [availableWidth, setAvailableWidth] = React.useState(Infinity)
  const width = fitPanelWidth(preferredWidth, availableWidth)
  useEscapeLayer(onClose)

  React.useLayoutEffect(() => {
    const frame = frameRef.current
    const container = placement === 'overlay' ? frame?.offsetParent : frame?.parentElement
    if (!container) return
    const measure = (): void => setAvailableWidth(container.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [placement])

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
      style={placement === 'fill' ? undefined : { width }}
      className={cn(
        'flex max-w-full border-l bg-card',
        placement === 'overlay' && 'absolute inset-y-0 right-0 z-10',
        placement === 'sibling' && 'relative shrink-0',
        placement === 'fill' && 'min-w-0 flex-1',
      )}
    >
      {placement === 'fill' ? null : (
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
