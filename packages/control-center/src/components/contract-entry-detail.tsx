import * as React from 'react'
import type { MessageFlavor } from '@super-line/core'
import { CodeBlock, Json } from '@/components/json-view'
import { DetailPanel } from '@/components/detail-panel'
import { RouteLink } from '@/components/route-link'
import { Button } from '@/components/ui/button'
import { DIRECTION_LABELS, KIND_LABELS, schemaPartsOf, type ContractEntry } from '@/lib/contract-entries'
import { flavorColor } from '@/lib/events'
import { schemaToType, typeText } from '@/lib/schema-type'
import { cn } from '@/lib/utils'

export type SchemaFormat = 'type' | 'json'
const SCHEMA_FORMATS: { value: SchemaFormat; label: string }[] = [
  { value: 'type', label: 'TypeScript' },
  { value: 'json', label: 'JSON Schema' },
]

export function FlavorBadge({ flavor }: { flavor: MessageFlavor }): React.JSX.Element {
  const color = flavorColor(flavor)
  return (
    <span
      className="whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium"
      style={{
        background: `color-mix(in srgb, ${color} 13.33%, transparent)`,
        color,
        border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
      }}
    >
      {KIND_LABELS[flavor]}
    </span>
  )
}

function TypeView({ schema }: { schema: unknown }): React.JSX.Element {
  const lines = React.useMemo(() => schemaToType(schema), [schema])
  return (
    <CodeBlock
      text={typeText(lines)}
      copyLabel="Copy type"
      className="max-h-none whitespace-pre-wrap break-words pr-11 font-mono"
    >
      {lines.map(({ code, comment }, index) => (
        <React.Fragment key={index}>
          {code}
          {comment ? (
            <span className="text-muted-foreground">
              {code.trim() ? ' ' : ''}
              {comment}
            </span>
          ) : null}
          {'\n'}
        </React.Fragment>
      ))}
    </CodeBlock>
  )
}

export function ContractEntryDetail({
  entry,
  format,
  onFormatChange,
  missingReason,
  onClose,
}: {
  entry: ContractEntry
  format: SchemaFormat
  onFormatChange: (format: SchemaFormat) => void
  /** Why a schema is absent from this contract. */
  missingReason: string
  onClose: () => void
}): React.JSX.Element {
  const { message, direction, role, plugin } = entry
  const parts = schemaPartsOf(message)
  const missing = parts.filter((part) => part.schema === undefined)
  return (
    <DetailPanel
      label={`${KIND_LABELS[message.flavor]} ${message.name}, ${role ? `${role} role` : 'every role'}`}
      onClose={onClose}
      placement="sibling"
      className="w-auto min-w-0 flex-1"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 break-all pt-1.5 font-mono text-sm font-semibold">{message.name}</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          close
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        <FlavorBadge flavor={message.flavor} /> {DIRECTION_LABELS[direction]} · {role ? `${role} role` : 'every role'}
        {plugin ? (
          <>
            {' '}
            · from the <RouteLink to={{ view: 'plugins', params: { plugin } }}>{plugin}</RouteLink> plugin
          </>
        ) : null}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
        <div role="group" aria-label="Schema format" className="inline-flex rounded-md border">
          {SCHEMA_FORMATS.map(({ value, label }) => (
            <button
              type="button"
              key={value}
              onClick={() => onFormatChange(value)}
              aria-pressed={format === value}
              className={cn(
                'px-2 py-1 transition-colors first:rounded-l-md last:rounded-r-md',
                format === value ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/40',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <RouteLink to={{ view: 'feed', params: { text: message.name } }}>Show in Live feed</RouteLink>
      </div>

      {parts.map(({ label, schema }) => (
        <section key={label} className="mt-4">
          <h3 className="mb-1 text-xs font-medium text-muted-foreground">{label}</h3>
          {schema === undefined ? (
            <p className="text-xs text-muted-foreground">Schema unavailable</p>
          ) : format === 'json' ? (
            <Json data={schema} className="max-h-none" />
          ) : (
            <TypeView schema={schema} />
          )}
        </section>
      ))}

      <div className="mt-4 flex max-w-[65ch] flex-col gap-2 text-xs text-muted-foreground">
        {missing.length > 0 ? <p>{missingReason}</p> : null}
        {missing.length < parts.length ? (
          <p>
            Read from the JSON Schema the server sends. It leaves out custom checks such as refinements, and a part it
            cannot describe, such as a Date, shows as unknown.
          </p>
        ) : null}
      </div>
    </DetailPanel>
  )
}
