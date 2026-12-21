import { andFilters, eq, gt, gte, has, ilike, isIn, lt, lte, neq, not, or } from '@super-line/core'
import type { CollectionInfo, CollectionQuery, Expr, OrderBy, Scalar } from '@super-line/core'
import { isMaskedField, isSortable, type Field, type FieldType } from './collection-fields'
import { formatList, parseList } from './navigation'

export type Operator = 'eq' | 'neq' | 'contains' | 'lt' | 'lte' | 'gt' | 'gte' | 'is' | 'has' | 'after' | 'before' | 'within'

/** `value` is what the input holds; for `after` and `before` it is epoch ms, for `within` a span such as `5h`. */
export interface Condition {
  field: string
  operator: Operator
  value: string
}

export const OPERATOR_LABELS: Record<Operator, string> = {
  eq: '=',
  neq: '≠',
  contains: 'contains',
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  is: 'is',
  has: 'includes',
  after: 'after',
  before: 'before',
  within: 'within last',
}

const COMPARISONS: Operator[] = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte']

/** The operators a field can be filtered with; none when it cannot be filtered at all. */
export function operatorsFor(field: Pick<Field, 'type' | 'options'> | undefined): Operator[] {
  switch (field?.type) {
    case 'datetime':
      return ['within', 'after', 'before']
    case 'boolean':
      return ['is']
    case 'number':
    case 'integer':
      return COMPARISONS
    case 'string':
      return field.options ? ['eq', 'neq'] : ['eq', 'neq', 'contains']
    case 'array':
      return ['has']
    case 'json':
      return []
    default:
      return [...COMPARISONS, 'contains', 'is', 'has', 'after', 'before', 'within']
  }
}

export function newCondition(field: Field | undefined): Condition {
  const operator = operatorsFor(field)[0] ?? 'eq'
  return { field: field?.name ?? '', operator, value: operator === 'is' ? 'true' : '' }
}

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 }
export type TimeUnit = keyof typeof UNIT_MS

export function parseSpan(value: string): { amount: string; unit: TimeUnit } {
  const match = /^(.*?)([mhd])?$/.exec(value)
  return { amount: match?.[1] ?? '', unit: (match?.[2] as TimeUnit | undefined) ?? 'h' }
}

const toNumber = (text: string): number | undefined => {
  const parsed = text.trim() === '' ? NaN : Number(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** The values a typed text can mean. More than one only when nothing says what the field holds. */
function scalarsFor(text: string, type: FieldType): Scalar[] {
  const parsed = toNumber(text)
  if (type === 'string') return [text]
  if (type === 'number' || type === 'integer' || type === 'datetime') return parsed === undefined ? [] : [parsed]
  return parsed === undefined ? [text] : [parsed, text]
}

/** The filter for one condition, or undefined while it is incomplete or its value does not fit the field. */
export function conditionFilter({ field, operator, value }: Condition, type: FieldType, now: number): Expr | undefined {
  if (field === '' || value.trim() === '') return undefined
  if (operator === 'is') return eq(field, value === 'true')
  if (operator === 'contains') return ilike(field, `%${value}%`)
  if (operator === 'within') {
    const { amount, unit } = parseSpan(value)
    const count = toNumber(amount)
    return count === undefined || count <= 0 ? undefined : gte(field, now - count * UNIT_MS[unit])
  }
  if (operator === 'after' || operator === 'before') {
    const ms = toNumber(value)
    if (ms === undefined) return undefined
    return operator === 'after' ? gt(field, ms) : lt(field, ms)
  }
  const scalars = scalarsFor(value, type)
  const [first] = scalars
  if (first === undefined) return undefined
  if (operator === 'has') return or(...scalars.map((scalar) => has(field, scalar)))
  if (operator === 'eq') return scalars.length === 1 ? eq(field, first) : isIn(field, scalars)
  if (operator === 'neq') return scalars.length === 1 ? neq(field, first) : not(isIn(field, scalars))
  return { lt, lte, gt, gte }[operator](field, first)
}

const isOperator = (value: string): value is Operator => Object.hasOwn(OPERATOR_LABELS, value)

/** The conditions as a route param. A masked field's value is left out, because the route is a shareable link. */
export function formatConditions(conditions: readonly Condition[], fields: readonly Field[]): string | undefined {
  return formatList(
    conditions.map(
      ({ field, operator, value }) => `${encodeURIComponent(field)}:${operator}:${isMaskedField(fields, field) ? '' : value}`,
    ),
  )
}

export function parseConditions(param: string | undefined): Condition[] {
  return parseList(param).flatMap((item) => {
    const [, encodedField, operator, value] = /^([^:]*):([^:]*):(.*)$/s.exec(item) ?? []
    if (encodedField === undefined || !isOperator(operator!)) return []
    return [{ field: parseList(encodedField)[0] ?? '', operator, value: value! }]
  })
}

export function defaultSort(info: CollectionInfo): OrderBy {
  return { field: info.key, dir: 'asc' }
}

export function parseSort(param: string | undefined, info: CollectionInfo, fields: readonly Field[]): OrderBy {
  const match = /^(.*):(asc|desc)$/s.exec(param ?? '')
  const field = fields.find((candidate) => candidate.name === match?.[1])
  return field && isSortable(field, info) ? { field: field.name, dir: match![2] as OrderBy['dir'] } : defaultSort(info)
}

export function toggleSort(current: OrderBy, field: string, info: CollectionInfo): string | undefined {
  const next: OrderBy = { field, dir: current.field === field && current.dir === 'asc' ? 'desc' : 'asc' }
  const standard = defaultSort(info)
  return next.field === standard.field && next.dir === standard.dir ? undefined : `${next.field}:${next.dir}`
}

/** What the server is asked for. CRDT documents can only be narrowed by a part of their id. */
export function buildQuery(
  info: CollectionInfo,
  fields: readonly Field[],
  { conditions, idText, sort }: { conditions: readonly Condition[]; idText: string; sort: OrderBy },
  now: number,
): Pick<CollectionQuery, 'filter' | 'orderBy'> {
  if (info.crdt) return { filter: idText ? ilike(info.key, `%${idText}%`) : undefined, orderBy: [sort] }
  const filter = andFilters(
    ...conditions
      .filter((condition) => !isMaskedField(fields, condition.field))
      .map((condition) => {
        const type = fields.find((field) => field.name === condition.field)?.type
        return conditionFilter(condition, type ?? 'unknown', now)
      }),
  )
  // the key breaks ties, so that a page starts where the one before it ended
  const orderBy = sort.field === info.key ? [sort] : [sort, defaultSort(info)]
  return { filter, orderBy }
}
