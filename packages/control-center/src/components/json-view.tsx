import * as React from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Json({ data, className }: { data: unknown; className?: string }): React.JSX.Element {
  const text = React.useMemo(() => JSON.stringify(data, null, 2), [data])
  return (
    <CodeBlock text={text} copyLabel="Copy JSON" className={className}>
      {text}
    </CodeBlock>
  )
}

/** Preformatted text with a copy button. `text` is what is copied; `children` is what is shown. */
export function CodeBlock({
  text,
  copyLabel,
  className,
  children,
}: {
  text: string
  copyLabel: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const [copied, setCopied] = React.useState(false)

  const copy = (): void => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <div className="relative">
      <pre
        className={cn(
          'max-h-[72vh] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-background/40 p-3 pr-10 text-xs leading-relaxed',
          className,
        )}
      >
        {children}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={copyLabel}
        title={copied ? 'Copied' : copyLabel}
        className="absolute right-2 top-2 rounded-md border bg-card p-1.5 text-muted-foreground transition-colors hover:text-foreground"
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  )
}
