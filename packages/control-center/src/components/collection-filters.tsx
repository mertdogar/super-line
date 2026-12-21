import * as React from 'react'
import { Plus, X } from 'lucide-react'
import type { CollectionInfo } from '@super-line/core'
import { setRouteParams, useTextParam } from '@/hooks/use-navigation'
import { hasSchemaFields, isMaskedField, type Field } from '@/lib/collection-fields'
import {
  conditionFilter,
  formatConditions,
  newCondition,
  operatorsFor,
  OPERATOR_LABELS,
  parseConditions,
  parseSpan,
  type Condition,
  type Operator,
  type TimeUnit,
} from '@/lib/collection-query'
import { cn } from '@/lib/utils'

const FIELD_CLASS = 'rounded-md border bg-transparent px-2 py-1 text-xs'

/** Epoch ms as the local wall-clock text a `datetime-local` input holds. */
function toLocalInput(epochMs: string): string {
  const ms = Number(epochMs)
  if (epochMs === '' || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? '' : new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function ConditionValue({
  condition: { operator, value },
  field,
  onChange,
}: {
  condition: Condition
  field: Field | undefined
  onChange: (value: string) => void
}): React.JSX.Element {
  if (operator === 'is' || field?.options) {
    const options = operator === 'is' ? ['true', 'false'] : field!.options!
    return (
      <select aria-label="Filter value" value={value} onChange={(event) => onChange(event.target.value)} className={FIELD_CLASS}>
        {options.includes(value) ? null : <option value={value}>{value || 'choose…'}</option>}
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    )
  }
  if (operator === 'within') {
    const { amount, unit } = parseSpan(value)
    return (
      <>
        <input
          type="number"
          min="1"
          aria-label="Filter value"
          value={amount}
          onChange={(event) => onChange(event.target.value && event.target.value + unit)}
          className={cn(FIELD_CLASS, 'w-20')}
        />
        <select
          aria-label="Filter time unit"
          value={unit}
          onChange={(event) => onChange(amount + (event.target.value as TimeUnit))}
          className={FIELD_CLASS}
        >
          <option value="m">minutes</option>
          <option value="h">hours</option>
          <option value="d">days</option>
        </select>
      </>
    )
  }
  if (operator === 'after' || operator === 'before') {
    return (
      <input
        type="datetime-local"
        aria-label="Filter value"
        value={toLocalInput(value)}
        onChange={(event) => onChange(event.target.value && String(new Date(event.target.value).getTime()))}
        className={FIELD_CLASS}
      />
    )
  }
  const isNumber = field?.type === 'number' || field?.type === 'integer'
  return (
    <input
      type={isNumber ? 'number' : 'text'}
      step={field?.type === 'integer' ? 1 : 'any'}
      aria-label="Filter value"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder="value"
      className={cn(FIELD_CLASS, 'w-40')}
    />
  )
}

function ConditionRow({
  condition,
  fields,
  freeText,
  onChange,
  onRemove,
}: {
  condition: Condition
  fields: Field[]
  /** The server reported no schema, so any field name can be typed. */
  freeText: boolean
  onChange: (condition: Condition) => void
  onRemove: () => void
}): React.JSX.Element {
  const field = fields.find((candidate) => candidate.name === condition.field)
  const operators = operatorsFor(field)
  const suggestionsId = React.useId()
  const masked = isMaskedField(fields, condition.field)
  const complete = conditionFilter(condition, field?.type ?? 'unknown', 0) !== undefined
  const changeField = (name: string): void => {
    const next = fields.find((candidate) => candidate.name === name)
    onChange({ ...newCondition(next), field: name })
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {freeText ? (
        <>
          <input
            aria-label="Filter field"
            value={condition.field}
            list={suggestionsId}
            onChange={(event) => changeField(event.target.value)}
            placeholder="field"
            className={cn(FIELD_CLASS, 'w-40 font-mono')}
          />
          <datalist id={suggestionsId}>
            {fields.map((candidate) =>
              candidate.secret ? null : (
                <option key={candidate.name} value={candidate.name}>
                  {candidate.label}
                </option>
              ),
            )}
          </datalist>
        </>
      ) : (
        <select
          aria-label="Filter field"
          value={condition.field}
          onChange={(event) => changeField(event.target.value)}
          className={cn(FIELD_CLASS, 'font-mono')}
        >
          {field && !masked ? null : <option value={condition.field}>{condition.field || 'choose…'}</option>}
          {fields.map((candidate) =>
            candidate.secret || operatorsFor(candidate).length === 0 ? null : (
              <option key={candidate.name} value={candidate.name}>
                {candidate.label}
              </option>
            ),
          )}
        </select>
      )}
      {masked ? null : (
        <>
          <select
            aria-label="Filter operator"
            value={condition.operator}
            onChange={(event) => {
              const operator = event.target.value as Operator
              const takesText = (candidate: Operator): boolean =>
                !['is', 'within', 'after', 'before'].includes(candidate)
              const keepsValue = takesText(operator) && takesText(condition.operator)
              onChange({ ...condition, operator, value: keepsValue ? condition.value : operator === 'is' ? 'true' : '' })
            }}
            className={FIELD_CLASS}
          >
            {(operators.includes(condition.operator) ? operators : [condition.operator, ...operators]).map((operator) => (
              <option key={operator} value={operator}>
                {OPERATOR_LABELS[operator]}
              </option>
            ))}
          </select>
          <ConditionValue condition={condition} field={field} onChange={(value) => onChange({ ...condition, value })} />
        </>
      )}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove the filter on ${condition.field || 'no field'}`}
        title="Remove filter"
        className="rounded p-1 text-muted-foreground hover:bg-accent/40 hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {masked ? (
        <span className="text-xs text-muted-foreground">Masked fields cannot be filtered.</span>
      ) : complete ? null : (
        <span className="text-xs text-muted-foreground">Not applied until it has a value.</span>
      )}
    </div>
  )
}

/** The conditions being edited. They reach the route, and so the server, once typing settles. */
function useConditions(param: string | undefined, fields: Field[]): [Condition[], (next: Condition[]) => void] {
  const [draft, setDraft] = React.useState<Condition[] | null>(null)
  const latestFields = React.useRef(fields)
  React.useEffect(() => {
    latestFields.current = fields
  })
  React.useEffect(() => {
    if (draft === null) return
    const timer = setTimeout(() => {
      setRouteParams({ filter: formatConditions(draft, latestFields.current) })
      setDraft(null)
    }, 250)
    return () => clearTimeout(timer)
  }, [draft])
  const conditions = React.useMemo(() => draft ?? parseConditions(param), [draft, param])
  return [conditions, setDraft]
}

/** Filters that run on the server, and a text search over the rows already loaded. Keyed by collection. */
export function CollectionFilters({
  info,
  fields,
  filterParam,
  children,
}: {
  info: CollectionInfo
  fields: Field[]
  filterParam: string | undefined
  children?: React.ReactNode
}): React.JSX.Element {
  const [conditions, setConditions] = useConditions(filterParam, fields)
  const [idText, setIdText] = useTextParam('id')
  const [findText, setFindText] = useTextParam('find')
  const addFilter = (): void => {
    const first = fields.find(
      (field) => field.name !== info.key && !field.secret && operatorsFor(field).length > 0,
    )
    setConditions([...conditions, newCondition(first)])
  }
  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {info.crdt ? (
          <input
            type="search"
            value={idText}
            onChange={(event) => setIdText(event.target.value)}
            placeholder="id contains…"
            aria-label="Document id contains"
            title="Documents can only be filtered by id. Upper and lower case differ."
            className={cn(FIELD_CLASS, 'w-52')}
          />
        ) : (
          <button
            type="button"
            onClick={addFilter}
            className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add filter
          </button>
        )}
        <input
          type="search"
          value={findText}
          onChange={(event) => setFindText(event.target.value)}
          placeholder="Find in loaded rows…"
          aria-label="Find in loaded rows"
          className={cn(FIELD_CLASS, 'w-44')}
        />
        {children}
      </div>
      {info.crdt
        ? null
        : conditions.map((condition, index) => (
            <ConditionRow
              key={index}
              condition={condition}
              fields={fields}
              freeText={!hasSchemaFields(info)}
              onChange={(next) => setConditions(conditions.map((other, position) => (position === index ? next : other)))}
              onRemove={() => setConditions(conditions.filter((_, position) => position !== index))}
            />
          ))}
    </div>
  )
}
