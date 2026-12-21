import * as React from 'react'
import { Keyboard, X } from 'lucide-react'
import { useEscapeLayer } from '@/hooks/use-escape-layer'

export interface Shortcut {
  keys: string
  label: string
}

/** The keyboard help. This one IS modal: it traps Tab, and gives focus back to its opener on close. */
export function ShortcutsSheet({
  shortcuts,
  onClose,
}: {
  shortcuts: readonly Shortcut[]
  onClose: () => void
}): React.JSX.Element {
  const sheetRef = React.useRef<HTMLDivElement>(null)
  const closeRef = React.useRef<HTMLButtonElement>(null)
  useEscapeLayer(onClose)
  React.useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    sheetRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      event.preventDefault() // the close button is the only control, so Tab always lands on it
      closeRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      opener?.focus?.()
    }
  }, [])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4" onClick={onClose}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-sm rounded-lg border bg-card p-4"
      >
        <div className="mb-3 flex items-center gap-2">
          <Keyboard className="h-4 w-4 text-muted-foreground" />
          <h2 className="mr-auto text-sm font-semibold">Keyboard shortcuts</h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <dl className="flex flex-col gap-1.5">
          {shortcuts.map((shortcut) => (
            <div key={shortcut.keys} className="flex items-center justify-between gap-3 text-sm">
              <dt className="text-muted-foreground">{shortcut.label}</dt>
              <dd className="shrink-0 rounded border bg-muted/60 px-1.5 py-0.5 font-mono text-xs">{shortcut.keys}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
