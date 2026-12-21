import type { InspectedContract, InspectedMessage, MessageFlavor } from '@super-line/core'
import { routeTo, type RouteParamsPatch, type RouteTarget } from './navigation'
import { buildOwnerIndex, ownerOfMessage, type Direction } from './plugins'

export interface ContractEntry {
  message: InspectedMessage
  direction: Direction
  /** The role block that declares it; `undefined` for the shared block. */
  role?: string
  /** The plugin that contributed it; `undefined` when the host declared it. */
  plugin?: string
}

export interface EntryGroup {
  role?: string
  direction: Direction
  entries: ContractEntry[]
}

export interface EntryFilters {
  text: string
  kinds: readonly string[]
  roles: readonly string[]
  plugins: readonly string[]
}

export const SHARED_ROLE = 'shared'
/** The plugin filter's value for entries no plugin contributed. */
export const HOST_OWNER = '(app)'

const DIRECTIONS: readonly Direction[] = ['clientToServer', 'serverToClient']
export const DIRECTION_LABELS: Record<Direction, string> = {
  clientToServer: 'client → server',
  serverToClient: 'server → client',
}
export const KIND_LABELS: Record<MessageFlavor, string> = {
  request: 'request',
  event: 'event',
  topic: 'topic',
  serverRequest: 'server request',
}

export function contractEntries(contract: InspectedContract): ContractEntry[] {
  const owners = buildOwnerIndex(contract.plugins)
  const blocks = [[undefined, contract.shared] as const, ...Object.entries(contract.roles)]
  return blocks.flatMap(([role, block]) =>
    DIRECTIONS.flatMap((direction) =>
      block[direction].map((message) => ({
        message,
        direction,
        role,
        plugin: ownerOfMessage(owners, role, direction, message.name),
      })),
    ),
  )
}

export function groupEntries(entries: readonly ContractEntry[]): EntryGroup[] {
  const groups: EntryGroup[] = []
  for (const entry of entries) {
    const group = groups.at(-1)
    if (group && group.role === entry.role && group.direction === entry.direction) group.entries.push(entry)
    else groups.push({ role: entry.role, direction: entry.direction, entries: [entry] })
  }
  return groups
}

export function filterEntries(entries: readonly ContractEntry[], filters: EntryFilters): ContractEntry[] {
  const text = filters.text.trim().toLowerCase()
  const allows = (selected: readonly string[], value: string): boolean =>
    selected.length === 0 || selected.includes(value)
  return entries.filter(
    ({ message, role, plugin }) =>
      message.name.toLowerCase().includes(text) &&
      allows(filters.kinds, message.flavor) &&
      allows(filters.roles, role ?? SHARED_ROLE) &&
      allows(filters.plugins, plugin ?? HOST_OWNER),
  )
}

/** The entry a route names. A `role` also reaches the shared entries, which every role has. */
export function findEntry(
  entries: readonly ContractEntry[],
  { name, direction, role }: RouteParamsPatch,
): ContractEntry | undefined {
  const candidates = entries.filter(
    (entry) => entry.message.name === name && (!direction || entry.direction === direction),
  )
  return (
    (role ? candidates.find((entry) => entry.role === role) : undefined) ??
    candidates.find((entry) => entry.role === undefined) ??
    (role ? undefined : candidates[0])
  )
}

export const entryRoute = ({ message, direction, role }: ContractEntry): RouteTarget =>
  routeTo.contractEntry({ name: message.name, direction, role })

/** The schemas this kind of entry declares; `schema` is `undefined` when the server did not send it. */
export function schemaPartsOf(message: InspectedMessage): { label: string; schema: unknown }[] {
  return message.flavor === 'event' || message.flavor === 'topic'
    ? [{ label: 'payload', schema: message.payload }]
    : [
        { label: 'input', schema: message.input },
        { label: 'output', schema: message.output },
      ]
}

export function hasNoSchema(message: InspectedMessage): boolean {
  return schemaPartsOf(message).every(({ schema }) => schema === undefined)
}

export function missingSchemaReason(entries: readonly ContractEntry[]): string {
  if (entries.every(({ message }) => hasNoSchema(message))) {
    return 'The server sent no schemas for any entry. Its JSON Schema converter did not load, or does not support the validation library this contract uses.'
  }
  return 'The server could not convert this schema to JSON Schema. That is expected for an entry that takes or returns nothing, such as z.void(). It also happens when part of the schema is a transform or a custom check.'
}
