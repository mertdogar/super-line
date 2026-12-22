import * as React from 'react'
import { DEFAULT_PANEL_WIDTH, fitPanelWidth, maxPanelWidth, MIN_PANEL_WIDTH, panelWidthForKey, savePanelWidth } from '@/lib/panel-width'

/** The left edge of a right-docked panel: drag it, or focus it and use the arrow keys. A double click resets it. */
export function PanelResizeHandle({
  width,
  availableWidth,
  onResize,
}: {
  width: number
  availableWidth: number
  onResize: (width: number) => void
}): React.JSX.Element {
  const dragStart = React.useRef<{ pointerX: number; width: number } | null>(null)
  const resizeAndSave = (next: number): void => {
    onResize(next)
    savePanelWidth(next)
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Panel width"
      aria-valuenow={width}
      aria-valuemin={MIN_PANEL_WIDTH}
      aria-valuemax={maxPanelWidth(availableWidth)}
      aria-valuetext={`${width} pixels`}
      title="Drag to resize, double-click to reset"
      className="group absolute inset-y-0 left-0 z-10 flex w-2 cursor-col-resize touch-none select-none items-center hover:bg-accent active:bg-accent focus-visible:-outline-offset-2"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        dragStart.current = { pointerX: event.clientX, width }
      }}
      onPointerMove={(event) => {
        if (!dragStart.current) return
        const { pointerX, width: startWidth } = dragStart.current
        onResize(fitPanelWidth(startWidth + pointerX - event.clientX, availableWidth))
      }}
      onLostPointerCapture={() => {
        if (dragStart.current && dragStart.current.width !== width) savePanelWidth(width)
        dragStart.current = null
      }}
      onDoubleClick={() => resizeAndSave(DEFAULT_PANEL_WIDTH)}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return
        const next = panelWidthForKey(event.key, width, availableWidth)
        if (next === undefined) return
        event.preventDefault()
        resizeAndSave(next)
      }}
    >
      <span aria-hidden="true" className="ml-0.5 h-8 w-0.5 rounded-full bg-muted-foreground/50 group-hover:bg-muted-foreground" />
    </div>
  )
}
