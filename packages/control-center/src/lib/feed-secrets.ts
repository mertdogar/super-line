import type { CollectionInfo, InspectorEvent } from '@super-line/core'
import { isKeySecret, secretReferences, type Row } from './collection-fields'
import { isErrorEvent } from './events'
import { hideCredentials, hideValues, isSecretName, MASK, maskSecrets } from './secrets'

/** What the declared collections say about secrets that no field name in the event gives away. */
export interface CollectionSecrets {
  /** The collection's key is a secret, so its row ids are too. */
  hidesIds(collection: string): boolean
  /** Fields that refer to such a row. */
  secretFields(collection: string): ReadonlySet<string>
}

const NO_FIELDS: ReadonlySet<string> = new Set()

/** Pass null while the collections are unknown: every row id is hidden until it is known to be harmless. */
export function collectionSecrets(collections: readonly CollectionInfo[] | null): CollectionSecrets {
  const secretKeyed = new Set(collections?.filter(isKeySecret).map((info) => info.name))
  const fields = new Map(collections?.map((info) => [info.name, secretReferences(info, collections)]))
  return {
    hidesIds: (collection) => collections === null || secretKeyed.has(collection),
    secretFields: (collection) => fields.get(collection) ?? NO_FIELDS,
  }
}

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A credential can be a room, a topic or an id too. */
function hideCredentialNames(event: InspectorEvent): InspectorEvent {
  const shown = Object.entries(event).flatMap(([name, value]) => {
    const text = typeof value === 'string' ? hideCredentials(value) : value
    return text === value ? [] : [[name, text]]
  })
  return shown.length === 0 ? event : { ...event, ...Object.fromEntries(shown) }
}

/** The event with its secret row ids and names masked: enough for its summary, which shows no payload. */
export function maskEventIds(rawEvent: InspectorEvent, secrets: CollectionSecrets): InspectorEvent {
  const event = hideCredentialNames(rawEvent)
  if ('n' in event && 'id' in event) {
    if (!secrets.hidesIds(event.n)) return hideInError(event, [])
    return hideInError({ ...event, id: MASK }, 'id' in rawEvent ? [rawEvent.id] : [])
  }
  if (event.type !== 'collection.write' || !Array.isArray(event.ops)) return hideInError(event, [])
  const hidden: string[] = []
  const ops = event.ops.map((op: unknown) => {
    if (!isRecord(op) || typeof op.id !== 'string') return op
    if (!secrets.hidesIds(String(op.n)) && hideCredentials(op.id) === op.id) return op
    hidden.push(op.id)
    return { ...op, id: MASK }
  })
  return hidden.length === 0 ? hideInError(event, []) : hideInError({ ...event, ops }, hidden)
}

function hideInError(event: InspectorEvent, ids: readonly string[]): InspectorEvent {
  if (!('error' in event) || !event.error) return event
  let message = hideCredentials(event.error.message)
  for (const id of ids) if (id !== '') message = message.replaceAll(id, MASK)
  return { ...event, error: { ...event.error, message } }
}

/**
 * A copy of the event with every likely secret masked, and the names of the payload fields that were. Its error
 * also hides what is masked in `request`, the event it answers.
 */
export function maskEvent(
  event: InspectorEvent,
  secrets: CollectionSecrets,
  request?: InspectorEvent,
): { event: InspectorEvent; masked: string[] } {
  // the server masks env itself, and shows only the keys it was told to reveal
  if (event.type === 'env.set') return { event, masked: [] }
  const names = new Set<string>()
  const hidden: unknown[] = request && isErrorEvent(event) ? maskSecrets(request as unknown as Row).hidden : []
  const mask = (row: Row, fields?: ReadonlySet<string>): Row => {
    const result = maskSecrets(row, fields)
    for (const name of result.masked) names.add(name)
    hidden.push(...result.hidden)
    return result.row
  }

  let masked = mask(maskEventIds(event, secrets) as unknown as Row) as unknown as InspectorEvent
  if (masked.type === 'collection.change' && isRecord(masked.row)) {
    masked = { ...masked, row: mask(masked.row, secrets.secretFields(masked.n)) }
  } else if (masked.type === 'collection.write' && Array.isArray(masked.ops)) {
    const ops = masked.ops.map((op: unknown) =>
      isRecord(op) && isRecord(op.d) ? { ...op, d: mask(op.d, secrets.secretFields(String(op.n))) } : op,
    )
    masked = { ...masked, ops }
  } else if (masked.type === 'collection.sub') {
    masked = { ...masked, query: maskComparisons(masked.query, secrets.secretFields(masked.n), names) }
  }
  if ('error' in masked && masked.error)
    masked = { ...masked, error: { ...masked.error, message: hideValues(masked.error.message, hidden) } }
  return { event: masked, masked: [...names] }
}

/** A filter names its field in `field` and holds the value beside it, so masking by property name misses it. */
function maskComparisons(node: unknown, secretFields: ReadonlySet<string>, names: Set<string>): unknown {
  if (Array.isArray(node)) return node.map((item) => maskComparisons(item, secretFields, names))
  if (!isRecord(node)) return node
  const { field } = node
  const secret = typeof field === 'string' && (isSecretName(field) || secretFields.has(field))
  return Object.fromEntries(
    Object.entries(node).map(([name, value]) => {
      if (!secret || !['value', 'values', 'pattern'].includes(name)) return [name, maskComparisons(value, secretFields, names)]
      names.add(field)
      return [name, MASK]
    }),
  )
}
