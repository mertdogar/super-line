import { ROW_CREATED_AT, ROW_UPDATED_AT } from '@super-line/core'
import type { CollectionInfo, InspectedContract } from '@super-line/core'
import { buildOwnerIndex, ownerOfCollection } from './plugins'

export type Row = Record<string, unknown>

/** `datetime` is a number that holds epoch ms. `unknown` is a field whose type nothing declares. */
export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'datetime' | 'array' | 'json' | 'unknown'

export interface Field {
  name: string
  label: string
  type: FieldType
  /** The allowed values, when the schema lists them. */
  options?: string[]
  /** Its name says it holds a secret, so the page masks it and neither filters nor sorts by it. */
  secret: boolean
  /** The collection this field points into (an advisory reference). */
  references?: string
}

type SchemaNode = Record<string, unknown>

const STORE_FIELDS: readonly Field[] = [
  { name: ROW_CREATED_AT, label: 'row created', type: 'datetime', secret: false },
  { name: ROW_UPDATED_AT, label: 'row updated', type: 'datetime', secret: false },
]

/** Kept by the collection store beside the row, not part of the row itself. */
export function isStoreField(name: string): boolean {
  return name === ROW_CREATED_AT || name === ROW_UPDATED_AT
}

const SECRET_NAME = /passw(or)?d|passphrase|passcode|secret|credential|(api|private|access|signing|encryption)key|token$/
const SECRET_WORDS = new Set(['pwd', 'token', 'tokens', 'jwt', 'salt', 'otp', 'pin', 'cvv', 'cvc', 'cookie', 'cookies', 'bearer', 'authorization'])
const DESCRIBES_A_SECRET = new Set(['id', 'ids', 'at', 'type', 'kind', 'name', 'label', 'count', 'length', 'status', 'policy', 'url'])

/** Whether a field name says its value is a secret. A guess: a secret under a neutral name is not found. */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (DESCRIBES_A_SECRET.has(words.at(-1) ?? '')) return false
  return SECRET_NAME.test(words.join('')) || words.some((word) => SECRET_WORDS.has(word))
}

/** `maxTokens: 4096` is an amount. */
const isTokenAmount = (name: string, type: string): boolean => (type === 'number' || type === 'integer') && /token/i.test(name)

const isSecretField = (name: string, type: FieldType): boolean =>
  type !== 'boolean' && isSecretName(name) && !isTokenAmount(name, type)

/** Whether a field, which `fields` may not know, is masked. */
export function isMaskedField(fields: readonly Field[], name: string): boolean {
  return fields.find((field) => field.name === name)?.secret ?? isSecretName(name)
}

const isTimeName = (name: string): boolean => /(At|_at|Until|_until)$|^timestamp$/.test(name)

function resolveLocalRef(root: SchemaNode, node: SchemaNode): SchemaNode {
  const match = typeof node.$ref === 'string' ? /^#\/(\$defs|definitions)\/(.+)$/.exec(node.$ref) : null
  const target = match ? (root[match[1]!] as Record<string, SchemaNode> | undefined)?.[match[2]!] : undefined
  return target ?? node
}

/** The schema nodes of every top-level field, one per branch that declares it. */
function propertyNodes(root: SchemaNode): Map<string, SchemaNode[]> {
  const nodesByName = new Map<string, SchemaNode[]>()
  const visited = new Set<SchemaNode>()
  const visit = (candidate: SchemaNode): void => {
    const node = resolveLocalRef(root, candidate)
    if (visited.has(node)) return
    visited.add(node)
    for (const [name, property] of Object.entries((node.properties ?? {}) as Record<string, SchemaNode>)) {
      nodesByName.set(name, [...(nodesByName.get(name) ?? []), resolveLocalRef(root, property)])
    }
    for (const branch of ['allOf', 'anyOf', 'oneOf'] as const) {
      if (Array.isArray(node[branch])) (node[branch] as SchemaNode[]).forEach(visit)
    }
  }
  visit(root)
  return nodesByName
}

function describeNodes(nodes: readonly SchemaNode[]): { types: Set<string>; options?: string[] } {
  const leaves = nodes.flatMap(function flatten(node: SchemaNode): SchemaNode[] {
    const union = node.anyOf ?? node.oneOf
    return Array.isArray(union) ? (union as SchemaNode[]).flatMap(flatten) : [node]
  })
  const types = new Set<string>()
  const options = new Set<string>()
  let listed = true
  for (const leaf of leaves) {
    const values = 'const' in leaf ? [leaf.const] : Array.isArray(leaf.enum) ? leaf.enum : undefined
    const declared = leaf.type === undefined ? (values ?? []).map((value) => typeof value) : [leaf.type].flat()
    for (const type of declared) types.add(String(type))
    if (declared.length === 0) types.add('unknown')
    if (values) for (const value of values) typeof value === 'string' && options.add(value)
    else if (leaf.type !== 'null') listed = false
  }
  types.delete('null')
  return { types, options: listed && options.size > 0 ? [...options] : undefined }
}

const FIELD_TYPES: Record<string, FieldType> = {
  string: 'string',
  number: 'number',
  integer: 'integer',
  boolean: 'boolean',
  array: 'array',
}

function fieldType(name: string, types: ReadonlySet<string>): FieldType {
  const [only] = types
  const type = types.size === 1 ? (FIELD_TYPES[only!] ?? 'json') : 'json'
  return (type === 'number' || type === 'integer') && isTimeName(name) ? 'datetime' : type
}

const jsonTypeOf = (value: unknown): string => (Array.isArray(value) ? 'array' : typeof value)

function typesInRows(rows: readonly Row[]): Map<string, Set<string>> {
  const typesByName = new Map<string, Set<string>>()
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      if (isStoreField(name)) continue
      const types = typesByName.get(name) ?? new Set()
      typesByName.set(name, types)
      if (value !== null && value !== undefined) types.add(jsonTypeOf(value))
    }
  }
  return typesByName
}

export function hasSchemaFields(info: CollectionInfo): boolean {
  return propertyNodes((info.schema ?? {}) as SchemaNode).size > 0
}

/**
 * The fields of a collection, primary key first and the store's own timestamps last. A collection whose schema
 * the server could not describe gets the fields seen in `rows` instead.
 */
export function collectionFields(info: CollectionInfo, rows: readonly Row[] = []): Field[] {
  const declared = propertyNodes((info.schema ?? {}) as SchemaNode)
  const fields = new Map<string, Field>()
  const add = (name: string, type: FieldType, options?: string[]): void => {
    fields.set(name, {
      name,
      label: name,
      type,
      secret: isSecretField(name, type),
      ...(options ? { options } : {}),
      ...(info.references[name] ? { references: info.references[name] } : {}),
    })
  }
  add(info.key, 'string')
  if (declared.size > 0) {
    for (const [name, nodes] of declared) {
      const { types, options } = describeNodes(nodes)
      add(name, fieldType(name, types), options)
    }
  } else {
    for (const [name, types] of typesInRows(rows)) add(name, types.size === 0 ? 'unknown' : fieldType(name, types))
  }
  return [...fields.values(), ...STORE_FIELDS]
}

/** The server orders strings and numbers; CRDT documents only by id and the store's timestamps. */
export function isSortable(field: Field, info: CollectionInfo): boolean {
  if (field.name === info.key || isStoreField(field.name)) return true
  return !info.crdt && !field.secret && ['string', 'number', 'integer', 'datetime'].includes(field.type)
}

const TELLING_NAME = /^(name|title|displayName|email|label|status|state|role|kind|type|queue|createdAt)$/

function columnRank(field: Field): number {
  if (field.secret || field.type === 'json' || field.type === 'array' || field.type === 'unknown') return 2
  if (field.options || field.references || field.type === 'boolean' || TELLING_NAME.test(field.name)) return 0
  return 1
}

const DEFAULT_COLUMN_COUNT = 7

/** The columns to start with: the key, then what tells rows apart, in the order the schema declares them. */
export function defaultColumns(fields: readonly Field[]): string[] {
  const names = new Set(fields.map((field) => field.name))
  const [key, ...rest] = fields.filter(
    (field) =>
      !(field.name === ROW_CREATED_AT && names.has('createdAt')) &&
      !(field.name === ROW_UPDATED_AT && names.has('updatedAt')),
  )
  if (!key) return []
  const chosen = new Set(
    [...rest].sort((a, b) => columnRank(a) - columnRank(b)).slice(0, DEFAULT_COLUMN_COUNT - 1),
  )
  return [key.name, ...rest.filter((field) => chosen.has(field)).map((field) => field.name)]
}

/** The remembered columns that still exist, always with the key; the defaults when none are remembered. */
export function shownColumns(fields: readonly Field[], remembered: readonly string[] | undefined): Field[] {
  const names = new Set(remembered ?? defaultColumns(fields))
  return fields.filter((field, index) => index === 0 || names.has(field.name))
}

export const MASK = '••••••'
const SERVER_REDACTED = '[Redacted]'

const isMaskable = (value: unknown): boolean => {
  if (typeof value === 'string') return value !== '' && value !== SERVER_REDACTED
  if (typeof value === 'number') return true
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0
}

/** Shorter values are too likely to be part of something else. */
const MIN_HIDDEN_LENGTH = 4
/** Shorter values are hidden only as a whole word. */
const MIN_PARTIAL_LENGTH = 8
const EVERYDAY_WORDS = new Set([
  'true', 'false', 'null', 'none', 'undefined', 'default', 'test', 'user', 'admin', 'root', 'guest', 'localhost',
  'password', 'secret', 'token', 'bearer', 'basic',
])

function textsIn(value: unknown): string[] {
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(textsIn)
  if (typeof value !== 'string' && typeof value !== 'number') return []
  const text = String(value).trim()
  return [text, JSON.stringify(text).slice(1, -1), text.replace(/^(bearer|basic|token)\s+/i, '')]
}

/** Free text with every repetition of these masked values hidden, except those that would garble it. */
export function hideValues(text: string, values: readonly unknown[]): string {
  const patterns = [...new Set(values.flatMap(textsIn))]
    .filter((value) => value.length >= MIN_HIDDEN_LENGTH && !EVERYDAY_WORDS.has(value.toLowerCase()))
    .sort((first, second) => second.length - first.length)
    .map((value) => {
      const literal = value.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
      return value.length < MIN_PARTIAL_LENGTH ? `(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])` : literal
    })
  return patterns.length === 0 ? text : text.replace(new RegExp(patterns.join('|'), 'gu'), MASK)
}

const isError = (value: Row): value is Row & { message: string } =>
  typeof value.message === 'string' && ('name' in value || 'code' in value)

export interface MaskedRow {
  row: Row
  /** The names of the fields that were masked. */
  masked: string[]
  /** The values they held. */
  hidden: unknown[]
}

/**
 * A copy of a row with every likely secret replaced by {@link MASK}, at any depth. An error message that repeats
 * one is masked there too. `secretFields` adds top-level fields that hold a secret under a neutral name.
 */
export function maskSecrets(row: Row, secretFields: ReadonlySet<string> = new Set()): MaskedRow {
  const masked = new Set<string>()
  const hidden: unknown[] = []
  const errors: { message: string }[] = []
  const maskObject = (source: Row, extra?: ReadonlySet<string>): Row => {
    const copy: Row = Object.fromEntries(
      Object.entries(source).map(([name, value]) => {
        const secret = extra?.has(name) || (isSecretName(name) && !isTokenAmount(name, typeof value))
        if (!secret || !isMaskable(value)) return [name, maskValue(value)]
        masked.add(name)
        hidden.push(value)
        return [name, MASK]
      }),
    )
    if (isError(copy)) errors.push(copy)
    return copy
  }
  const maskValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(maskValue)
    return typeof value === 'object' && value !== null ? maskObject(value as Row) : value
  }
  const maskedRow = maskObject(row, secretFields)
  if (hidden.length > 0) for (const error of errors) error.message = hideValues(error.message, hidden)
  return { row: maskedRow, masked: [...masked], hidden }
}

/** A row's primary key, or undefined when the server redacts it. */
export function rowId(row: Row, key: string): string | undefined {
  const id = row[key]
  return typeof id === 'string' && id !== SERVER_REDACTED ? id : undefined
}

export function isKeySecret(info: CollectionInfo): boolean {
  return isSecretName(info.key)
}

/** Fields that hold the key of a collection whose key is itself a secret. */
export function secretReferences(info: CollectionInfo, collections: readonly CollectionInfo[]): Set<string> {
  const secretKeyed = new Set(collections.filter(isKeySecret).map((collection) => collection.name))
  return new Set(Object.keys(info.references).filter((field) => secretKeyed.has(info.references[field]!)))
}

export type Cell =
  | { kind: 'missing' }
  | { kind: 'masked' }
  | { kind: 'time'; ms: number }
  | { kind: 'reference'; text: string; collection: string }
  | { kind: 'text' | 'code'; text: string }

const CELL_LENGTH = 200
// smaller numbers under a name such as `updatedAt` are seconds or a counter, not epoch ms
const EARLIEST_EPOCH_MS = 1e11

/** What one table cell shows for a field of an already masked row. */
export function cellOf(row: Row, field: Field): Cell {
  const value = row[field.name]
  if (value === undefined) return { kind: 'missing' }
  if (value === MASK) return { kind: 'masked' }
  if (field.type === 'datetime' && typeof value === 'number' && value >= EARLIEST_EPOCH_MS) return { kind: 'time', ms: value }
  if (typeof value === 'string') {
    if (value === '') return { kind: 'code', text: '""' }
    if (field.references && value !== SERVER_REDACTED) return { kind: 'reference', text: value, collection: field.references }
    return { kind: 'text', text: value.slice(0, CELL_LENGTH) }
  }
  if (typeof value === 'number' || typeof value === 'boolean') return { kind: 'text', text: String(value) }
  return { kind: 'code', text: (JSON.stringify(value) ?? String(value)).slice(0, CELL_LENGTH) }
}

const rowTexts = new WeakMap<Row, string>()

/** Whether an already masked row contains `text` anywhere. */
export function rowContains(row: Row, text: string): boolean {
  let rowText = rowTexts.get(row)
  if (rowText === undefined) {
    rowText = JSON.stringify(row).toLowerCase()
    rowTexts.set(row, rowText)
  }
  return rowText.includes(text.toLowerCase())
}

export interface CollectionGroup {
  /** The plugin that declares these collections, or undefined for the app's own. */
  plugin?: string
  collections: CollectionInfo[]
}

/** The app's own collections first, then one group per plugin in the order the server lists them. */
export function groupCollections(collections: readonly CollectionInfo[], contract: InspectedContract | null): CollectionGroup[] {
  const owners = buildOwnerIndex(contract?.plugins)
  const plugins = [undefined, ...(contract?.plugins ?? []).map((plugin) => plugin.name)]
  return plugins
    .map((plugin) => ({
      plugin,
      collections: collections.filter((collection) => ownerOfCollection(owners, collection.name) === plugin),
    }))
    .filter((group) => group.collections.length > 0)
}

export interface CollectionPreferences {
  last?: string
  columns: Record<string, string[]>
}

export function parsePreferences(stored: string | null): CollectionPreferences {
  try {
    const { last, columns } = JSON.parse(stored ?? '') as { last?: unknown; columns?: unknown }
    return {
      last: typeof last === 'string' ? last : undefined,
      columns: Object.fromEntries(
        Object.entries((columns ?? {}) as Record<string, unknown>).filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) && entry[1].every((name) => typeof name === 'string'),
        ),
      ),
    }
  } catch {
    return { columns: {} }
  }
}
