import * as React from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Popover } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export interface MultiSelectGroup<T extends string = string> {
  label: string
  options: { value: T; label: string }[]
}

/** A compact popover multi-select. Empty selection means "all" (filter off); checking narrows. */
export function MultiSelect<T extends string = string>({
  label,
  groups,
  selected,
  onChange,
}: {
  label: string
  groups: MultiSelectGroup<T>[]
  selected: Set<T>
  onChange: (next: Set<T>) => void
}): React.JSX.Element {
  const toggle = (v: T): void => {
    const next = new Set(selected)
    if (next.has(v)) next.delete(v)
    else next.add(v)
    onChange(next)
  }
  const toggleGroup = (g: MultiSelectGroup<T>): void => {
    const allOn = g.options.every((o) => selected.has(o.value))
    const next = new Set(selected)
    for (const o of g.options) {
      if (allOn) next.delete(o.value)
      else next.add(o.value)
    }
    onChange(next)
  }

  const trigger = selected.size === 0 ? `All ${label.toLowerCase()}` : `${label}: ${selected.size}`

  return (
    <Popover
      label={label}
      className="max-h-72 w-56 overflow-auto"
      trigger={(triggerProps) => (
        <button
          {...triggerProps}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
            selected.size > 0 ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/40',
          )}
        >
          {trigger}
          <ChevronDown className="h-3 w-3" />
        </button>
      )}
    >
      {groups.map((g) => {
        const grouped = groups.length > 1 || g.label !== ''
        const allOn = g.options.every((o) => selected.has(o.value))
        return (
          <div key={g.label} className="mb-1 last:mb-0">
            {grouped ? (
              <button type="button"
                onClick={() => toggleGroup(g)}
                className="flex w-full items-center justify-between rounded px-2 py-1 text-[10px] uppercase tracking-wide text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2"
              >
                {g.label}
                <span>{allOn ? 'clear' : 'all'}</span>
              </button>
            ) : null}
            {g.options.map((o) => (
              <OptionRow key={o.value} label={o.label} checked={selected.has(o.value)} onClick={() => toggle(o.value)} />
            ))}
          </div>
        )
      })}
    </Popover>
  )
}

function OptionRow({
  label,
  checked,
  onClick,
}: {
  label: string
  checked: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <button type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent/40 focus-visible:-outline-offset-2"
    >
      <span
        className={cn(
          'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border',
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
        )}
      >
        {checked ? <Check className="h-2.5 w-2.5" /> : null}
      </span>
      <span className="truncate font-mono">{label}</span>
    </button>
  )
}
