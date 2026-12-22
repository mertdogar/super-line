import * as React from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** Which fields `maskSecrets` hid from the value below, with the button that shows them. */
export function SecretNotice({
  names,
  note,
  revealed,
  onToggle,
}: {
  names: readonly string[]
  /** What `redact` does not reach here. */
  note?: string
  revealed: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <div className="rounded-md border p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words">
          {revealed ? 'Showing' : 'Masked'} <span className="font-mono">{names.join(', ')}</span>
        </p>
        <Button size="xs" variant="outline" className="shrink-0" onClick={onToggle} aria-pressed={revealed}>
          {revealed ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
          {revealed ? 'Hide' : 'Reveal'}
        </Button>
      </div>
      <p className="mt-2 text-muted-foreground">
        Only this page hides it: the value already reached the browser. To keep it on the server, set{' '}
        <code>{`inspector({ redact: [${names.map((name) => `'${name}'`).join(', ')}] })`}</code>.
        {note ? ` ${note}` : null}
      </p>
    </div>
  )
}
