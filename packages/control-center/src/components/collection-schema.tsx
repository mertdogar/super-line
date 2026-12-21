import * as React from 'react'
import { ArrowRight, ChevronRight, KeyRound } from 'lucide-react'
import type { CollectionInfo } from '@super-line/core'
import { RouteLink } from '@/components/route-link'
import { hasSchemaFields, isStoreField, type Field } from '@/lib/collection-fields'
import { routeTo } from '@/lib/navigation'
import { cn, plural } from '@/lib/utils'

const typeLabel = (field: Field): string =>
  field.options ? field.options.join(' | ') : field.type === 'datetime' ? 'number, epoch ms' : field.type

/** One line until it is opened: the field count, the key, and the references as links. */
export function CollectionSchema({ info, fields }: { info: CollectionInfo; fields: Field[] }): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const listId = React.useId()
  const declared = hasSchemaFields(info)
  const schemaFields = fields.filter((field) => !isStoreField(field.name))
  const references = Object.entries(info.references)
  return (
    <div className="shrink-0 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="text-sm font-semibold">{info.name}</h2>
        <button
          type="button"
          onClick={() => setOpen((wasOpen) => !wasOpen)}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          className="inline-flex items-center gap-1 rounded text-muted-foreground hover:text-foreground"
        >
          <ChevronRight className={cn('h-3.5 w-3.5', open && 'rotate-90')} aria-hidden="true" />
          {declared ? plural(schemaFields.length, 'field') : 'Schema not reported'}, key{' '}
          <span className="font-mono">{info.key}</span>
        </button>
        {references.map(([field, target]) => (
          <span key={field} className="inline-flex items-center gap-1 text-muted-foreground">
            <span className="font-mono">{field}</span>
            <ArrowRight className="h-3 w-3" aria-label="refers to" />
            <RouteLink to={routeTo.collection(target)} className="font-mono text-foreground">
              {target}
            </RouteLink>
          </span>
        ))}
      </div>
      {open ? (
        <div id={listId} className="mt-2 max-h-48 overflow-auto rounded-md border bg-card/40 p-3">
          {declared ? null : (
            <p className="mb-2 text-muted-foreground">
              The server could not describe this schema. These are the fields seen in the loaded rows.
            </p>
          )}
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-x-6 gap-y-1">
            {schemaFields.map((field) => (
              <div key={field.name} className="flex min-w-0 items-center gap-1.5">
                {field.name === info.key ? <KeyRound className="h-3 w-3 shrink-0" aria-label="Primary key" /> : null}
                <dt className="shrink-0 font-mono">{field.name}</dt>
                <dd className="truncate text-muted-foreground" title={typeLabel(field)}>
                  {typeLabel(field)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  )
}
