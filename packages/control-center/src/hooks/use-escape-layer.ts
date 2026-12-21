import * as React from 'react'

const layers: Array<() => void> = []

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.isComposing) layers.at(-1)?.()
}

/** Esc closes one thing at a time: only the most recently opened active layer gets it. */
export function useEscapeLayer(onEscape: () => void, active = true): void {
  const latestOnEscape = React.useRef(onEscape)
  React.useEffect(() => {
    latestOnEscape.current = onEscape
  })
  React.useEffect(() => {
    if (!active) return
    const layer = (): void => latestOnEscape.current()
    if (layers.length === 0) document.addEventListener('keydown', onKeyDown)
    layers.push(layer)
    return () => {
      layers.splice(layers.indexOf(layer), 1)
      if (layers.length === 0) document.removeEventListener('keydown', onKeyDown)
    }
  }, [active])
}
