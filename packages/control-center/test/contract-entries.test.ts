import { describe, expect, it } from 'vitest'
import type { InspectedContract } from '@super-line/core'
import {
  contractEntries,
  entryRoute,
  filterEntries,
  findEntry,
  groupEntries,
  HOST_OWNER,
  missingSchemaReason,
  schemaPartsOf,
} from '../src/lib/contract-entries'

const contract: InspectedContract = {
  shared: {
    clientToServer: [
      { name: 'whoami', flavor: 'request', output: { type: 'object' } },
      { name: 'sendMessage', flavor: 'request' },
    ],
    serverToClient: [{ name: 'nudge', flavor: 'event', payload: { type: 'string' } }],
  },
  roles: {
    user: {
      clientToServer: [{ name: 'nudge', flavor: 'request', input: {}, output: {} }],
      serverToClient: [{ name: 'ticker', flavor: 'topic', payload: {} }],
    },
    guest: { clientToServer: [{ name: 'signIn', flavor: 'request', input: {}, output: {} }], serverToClient: [] },
  },
  plugins: [
    {
      name: 'auth',
      runtime: true,
      contract: {
        collections: [],
        shared: { clientToServer: ['whoami'], serverToClient: [] },
        roles: { guest: { clientToServer: ['signIn'], serverToClient: [] } },
      },
    },
  ],
}
const entries = contractEntries(contract)
const names = (list: typeof entries): string[] => list.map((entry) => `${entry.role ?? 'shared'}.${entry.message.name}`)
const noFilters = { text: '', kinds: [], roles: [], plugins: [] }

describe('contractEntries', () => {
  it('lists every message with its role, direction and plugin, shared first', () => {
    expect(names(entries)).toEqual([
      'shared.whoami',
      'shared.sendMessage',
      'shared.nudge',
      'user.nudge',
      'user.ticker',
      'guest.signIn',
    ])
    expect(entries[0]).toMatchObject({ role: undefined, direction: 'clientToServer', plugin: 'auth' })
    expect(entries[1]!.plugin).toBeUndefined()
    expect(entries[5]).toMatchObject({ role: 'guest', plugin: 'auth' })
  })

  it('groups consecutive entries that share a role and a direction', () => {
    expect(groupEntries(entries).map((group) => [group.role, group.direction, group.entries.length])).toEqual([
      [undefined, 'clientToServer', 2],
      [undefined, 'serverToClient', 1],
      ['user', 'clientToServer', 1],
      ['user', 'serverToClient', 1],
      ['guest', 'clientToServer', 1],
    ])
  })
})

describe('filterEntries', () => {
  it('keeps everything without filters', () => {
    expect(filterEntries(entries, noFilters)).toEqual(entries)
  })

  it('matches the name, ignoring case and outer spaces', () => {
    expect(names(filterEntries(entries, { ...noFilters, text: ' SEND ' }))).toEqual(['shared.sendMessage'])
  })

  it('narrows by kind, role and plugin together', () => {
    expect(names(filterEntries(entries, { ...noFilters, kinds: ['event', 'topic'] }))).toEqual([
      'shared.nudge',
      'user.ticker',
    ])
    expect(names(filterEntries(entries, { ...noFilters, roles: ['shared'], plugins: ['auth'] }))).toEqual([
      'shared.whoami',
    ])
    expect(names(filterEntries(entries, { ...noFilters, plugins: [HOST_OWNER], roles: ['guest'] }))).toEqual([])
  })
})

describe('findEntry', () => {
  it('finds nothing without a name, or for a name the contract does not have', () => {
    expect(findEntry(entries, {})).toBeUndefined()
    expect(findEntry(entries, { name: 'nope' })).toBeUndefined()
  })

  it('prefers the entry of the given role, then the shared one', () => {
    expect(findEntry(entries, { name: 'nudge', role: 'user' })).toMatchObject({ role: 'user' })
    expect(findEntry(entries, { name: 'nudge', role: 'guest' })).toMatchObject({ role: undefined })
    expect(findEntry(entries, { name: 'whoami', role: 'user' })).toMatchObject({ role: undefined })
    expect(findEntry(entries, { name: 'nudge' })).toMatchObject({ role: undefined })
  })

  it('respects the direction', () => {
    expect(findEntry(entries, { name: 'nudge', role: 'user', direction: 'serverToClient' })).toMatchObject({
      role: undefined,
    })
    expect(findEntry(entries, { name: 'whoami', direction: 'serverToClient' })).toBeUndefined()
  })

  it('finds a role entry when no role is given, but not under a role that lacks it', () => {
    expect(findEntry(entries, { name: 'signIn' })).toMatchObject({ role: 'guest' })
    expect(findEntry(entries, { name: 'signIn', role: 'user' })).toBeUndefined()
  })

  it('gets every entry back from its own route', () => {
    for (const entry of entries) expect(findEntry(entries, entryRoute(entry).params!)).toBe(entry)
  })
})

describe('schemas', () => {
  it('names the schemas an entry should have, sent or not', () => {
    expect(schemaPartsOf(contract.shared.clientToServer[0]!)).toEqual([
      { label: 'input', schema: undefined },
      { label: 'output', schema: { type: 'object' } },
    ])
    expect(schemaPartsOf(contract.shared.serverToClient[0]!)).toEqual([{ label: 'payload', schema: { type: 'string' } }])
  })

  it('tells one missing schema from a server that sent none', () => {
    expect(missingSchemaReason(entries)).toMatch(/could not describe this as JSON Schema/)
    const bare = entries.map((entry) => ({ ...entry, message: { name: entry.message.name, flavor: entry.message.flavor } }))
    expect(missingSchemaReason(bare)).toMatch(/no schemas for any entry/)
    const onlyNothingMarked = bare.map((entry) => ({ ...entry, message: { ...entry.message, input: { not: {}, tsType: 'void' } } }))
    expect(missingSchemaReason(onlyNothingMarked)).toMatch(/no schemas for any entry/)
  })
})
