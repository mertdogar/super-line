import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { Popover } from '@/components/ui/popover'
import type { Field } from '@/lib/collection-fields'

/** Choose the table's columns. The primary key always shows, because it is what opens a row. */
export function CollectionColumns({
  fields,
  shown,
  customized,
  onChange,
}: {
  fields: Field[]
  shown: Field[]
  customized: boolean
  /** Undefined goes back to the default columns. */
  onChange: (names: string[] | undefined) => void
}): React.JSX.Element {
  const shownNames = new Set(shown.map((field) => field.name))
  const toggle = (name: string): void => {
    if (!shownNames.delete(name)) shownNames.add(name)
    onChange([...shownNames])
  }
  return (
    <Popover
      label="Columns"
      className="max-h-80 w-60 overflow-auto"
      trigger={(triggerProps) => (
        <button
          {...triggerProps}
          className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
        >
          Columns: {shown.length} of {fields.length}
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    >
      {fields.map((field, index) => (
        <label
          key={field.name}
          className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-accent/40 has-disabled:text-muted-foreground"
        >
          <input
            type="checkbox"
            checked={shownNames.has(field.name)}
            disabled={index === 0}
            onChange={() => toggle(field.name)}
            className="accent-primary"
          />
          <span className="truncate font-mono">{field.label}</span>
          {index === 0 ? <span className="ml-auto">key</span> : null}
          {field.secret ? <span className="ml-auto text-muted-foreground">masked</span> : null}
        </label>
      ))}
      {customized ? (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          className="mt-1 w-full rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground focus-visible:-outline-offset-2"
        >
          Use the default columns
        </button>
      ) : null}
    </Popover>
  )
}
