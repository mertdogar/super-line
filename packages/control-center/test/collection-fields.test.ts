import { describe, expect, it } from 'vitest'
import type { CollectionInfo, InspectedContract } from '@super-line/core'
import {
  cellOf,
  collectionFields,
  defaultColumns,
  groupCollections,
  isMaskedField,
  isSecretName,
  isSortable,
  MASK,
  maskSecrets,
  parsePreferences,
  rowContains,
  rowId,
  secretReferences,
  shownColumns,
  type Field,
} from '../src/lib/collection-fields.js'

const info = (patch: Partial<CollectionInfo> = {}): CollectionInfo => ({
  name: 'tasks',
  key: 'id',
  references: {},
  crdt: false,
  ...patch,
})
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties })
const byName = (fields: Field[]) => Object.fromEntries(fields.map((field) => [field.name, field]))

describe('collectionFields', () => {
  it('reads types, options and references, and puts the key first and the store timestamps last', () => {
    const fields = collectionFields(
      info({
        references: { projectId: 'projects' },
        schema: object({
          projectId: { type: 'string' },
          id: { type: 'string' },
          status: { type: 'string', enum: ['todo', 'done'] },
          assigneeId: { type: ['string', 'null'] },
          deletedAt: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          priority: { type: 'integer' },
          roles: { type: 'array', items: { type: 'string' } },
          input: {},
          either: { anyOf: [{ type: 'string' }, { type: 'object' }] },
        }),
      }),
    )
    expect(fields.map((field) => field.name)).toEqual([
      'id', 'projectId', 'status', 'assigneeId', 'deletedAt', 'priority', 'roles', 'input', 'either', '_createdAt', '_updatedAt',
    ])
    const field = byName(fields)
    expect(field.projectId).toMatchObject({ type: 'string', references: 'projects' })
    expect(field.status).toMatchObject({ type: 'string', options: ['todo', 'done'] })
    expect(field.assigneeId!.type).toBe('string')
    expect(field.deletedAt!.type).toBe('datetime')
    expect(field.priority!.type).toBe('integer')
    expect(field.roles!.type).toBe('array')
    expect(field.input!.type).toBe('json')
    expect(field.either!.type).toBe('json')
  })

  it('merges the branches of a union row, and follows a local $ref', () => {
    const fields = collectionFields(
      info({
        schema: {
          $ref: '#/$defs/Part',
          $defs: {
            Part: {
              anyOf: [
                object({ id: { type: 'string' }, type: { const: 'text' }, text: { type: 'string' } }),
                object({ id: { type: 'string' }, type: { const: 'file' } }),
              ],
            },
          },
        },
      }),
    )
    expect(fields.map((field) => field.name).slice(0, 3)).toEqual(['id', 'type', 'text'])
    expect(byName(fields).type).toMatchObject({ type: 'string', options: ['text', 'file'] })
  })

  it('infers fields from the rows when the server has no schema', () => {
    const fields = byName(
      collectionFields(info(), [
        { id: 'a', createdAt: 1797894702267, editedAt: null, mixed: 1, _createdAt: 1 },
        { id: 'b', content: 'hi', mixed: 'x' },
      ]),
    )
    expect(fields.createdAt!.type).toBe('datetime')
    expect(fields.editedAt!.type).toBe('unknown')
    expect(fields.content!.type).toBe('string')
    expect(fields.mixed!.type).toBe('json')
    expect(fields._createdAt!.label).toBe('row created')
  })
})

describe('columns', () => {
  const plain = (name: string, type = 'string'): [string, unknown] => [name, { type }]

  it('shows every field of a small collection', () => {
    const fields = collectionFields(info({ schema: object(Object.fromEntries([plain('id'), plain('name')])) }))
    expect(defaultColumns(fields)).toEqual(['id', 'name', '_createdAt', '_updatedAt'])
  })

  it('picks the fields that tell rows apart from a wide one, in schema order', () => {
    const noise = Array.from({ length: 12 }, (_, index) => plain(`noise${index}`))
    const fields = collectionFields(
      info({
        schema: object({
          input: {},
          ...Object.fromEntries(noise),
          id: { type: 'string' },
          status: { type: 'string', enum: ['queued', 'done'] },
          createdAt: { type: 'number' },
        }),
      }),
    )
    const columns = defaultColumns(fields)
    expect(columns).toHaveLength(7)
    expect(columns[0]).toBe('id')
    expect(columns.slice(-2)).toEqual(['status', 'createdAt'])
    expect(columns).not.toContain('input')
  })

  it('restores remembered columns, ignores fields that are gone, and keeps the key', () => {
    const fields = collectionFields(info({ schema: object(Object.fromEntries([plain('id'), plain('name'), plain('kind')])) }))
    expect(shownColumns(fields, ['kind', 'removed']).map((field) => field.name)).toEqual(['id', 'kind'])
    expect(shownColumns(fields, []).map((field) => field.name)).toEqual(['id'])
  })

  it('sorts documents by id and store time only, and never by a secret', () => {
    const schema = object({ id: { type: 'string' }, title: { type: 'string' }, passwordHash: { type: 'string' } })
    const fields = byName(collectionFields(info({ schema })))
    expect(isSortable(fields.title!, info())).toBe(true)
    expect(isSortable(fields.passwordHash!, info())).toBe(false)
    expect(isSortable(fields.title!, info({ crdt: true }))).toBe(false)
    expect(isSortable(fields._updatedAt!, info({ crdt: true }))).toBe(true)
  })
})

describe('secrets', () => {
  it('recognises secret names, but not names that only describe a secret', () => {
    for (const name of ['password', 'passwordHash', 'clientSecret', 'api_key', 'accessToken', 'refreshtoken', 'token', 'x-api-key', 'salt', 'otp', 'Authorization'])
      expect(isSecretName(name), name).toBe(true)
    for (const name of ['id', 'tokenId', 'apiKeyId', 'authId', 'tokenType', 'passwordUpdatedAt', 'pinned', 'monkey', 'keyboard', 'nodeKey', 'tokenizer'])
      expect(isSecretName(name), name).toBe(false)
  })

  it('masks at every depth and leaves amounts, blanks and server-redacted values alone', () => {
    const { row, masked } = maskSecrets({
      id: 'a',
      passwordHash: 'scrypt$1',
      token: null,
      secret: '',
      apiKey: '[Redacted]',
      hasPassword: true,
      maxTokens: 4096,
      input: { headers: [{ authorization: 'Bearer x' }], credentials: { user: 'u' } },
    })
    expect(row).toEqual({
      id: 'a',
      passwordHash: MASK,
      token: null,
      secret: '',
      apiKey: '[Redacted]',
      hasPassword: true,
      maxTokens: 4096,
      input: { headers: [{ authorization: MASK }], credentials: MASK },
    })
    expect(masked).toEqual(['passwordHash', 'authorization', 'credentials'])
  })

  it('cannot be found by searching the masked row', () => {
    const { row } = maskSecrets({ id: 'a', passwordHash: 'scrypt$1' })
    expect(rowContains(row, 'SCRYPT')).toBe(false)
    expect(rowContains(row, 'passwordhash')).toBe(true)
  })

  it('masks a reference to a collection whose key is itself a secret', () => {
    const invites = info({ name: 'invites', key: 'token' })
    const uses = info({ name: 'uses', references: { invite: 'invites', userId: 'users' } })
    const secret = secretReferences(uses, [invites, uses, info({ name: 'users' })])
    expect([...secret]).toEqual(['invite'])
    expect(maskSecrets({ id: 'u', invite: 'abc', userId: 'x' }, secret).row).toEqual({ id: 'u', invite: MASK, userId: 'x' })
  })

  it('knows a masked field by its declared type, else by its name', () => {
    const fields = collectionFields(info({ schema: object({ id: { type: 'string' }, maxTokens: { type: 'integer' } }) }))
    expect(isMaskedField(fields, 'maxTokens')).toBe(false)
    expect(isMaskedField(fields, 'input.token')).toBe(true)
  })
})

describe('cellOf', () => {
  const field = (patch: Partial<Field>): Field => ({ name: 'f', label: 'f', type: 'string', secret: false, ...patch })

  it('shows each kind of value for what it is', () => {
    expect(cellOf({}, field({}))).toEqual({ kind: 'missing' })
    expect(cellOf({ f: null }, field({}))).toEqual({ kind: 'code', text: 'null' })
    expect(cellOf({ f: '' }, field({}))).toEqual({ kind: 'code', text: '""' })
    expect(cellOf({ f: MASK }, field({}))).toEqual({ kind: 'masked' })
    expect(cellOf({ f: 'p1' }, field({ references: 'projects' }))).toEqual({ kind: 'reference', text: 'p1', collection: 'projects' })
    expect(cellOf({ f: ['a'] }, field({ type: 'array' }))).toEqual({ kind: 'code', text: '["a"]' })
  })

  it('reads a time only from a number that can be epoch ms', () => {
    expect(cellOf({ f: 1797894702267 }, field({ type: 'datetime' }))).toEqual({ kind: 'time', ms: 1797894702267 })
    expect(cellOf({ f: 1797894702 }, field({ type: 'datetime' }))).toEqual({ kind: 'text', text: '1797894702' })
  })
})

describe('rowId', () => {
  it('is unknown when the server redacts the key', () => {
    expect(rowId({ id: 'a' }, 'id')).toBe('a')
    expect(rowId({ id: '[Redacted]' }, 'id')).toBeUndefined()
  })
})

describe('groupCollections', () => {
  it("lists the app's own first, then each plugin that declares any", () => {
    const contract = {
      plugins: [
        { name: 'auth', runtime: true, contract: { collections: ['users'] } },
        { name: 'inspector', runtime: true },
      ],
    } as unknown as InspectedContract
    const collections = [info({ name: 'users' }), info({ name: 'tasks' })]
    expect(groupCollections(collections, contract).map((group) => [group.plugin, group.collections.map((c) => c.name)])).toEqual([
      [undefined, ['tasks']],
      ['auth', ['users']],
    ])
    expect(groupCollections(collections, null)).toEqual([{ plugin: undefined, collections }])
  })
})

describe('parsePreferences', () => {
  it('survives anything found in storage', () => {
    expect(parsePreferences(null)).toEqual({ columns: {} })
    expect(parsePreferences('nonsense')).toEqual({ columns: {} })
    expect(parsePreferences('{"last":3,"columns":{"a":["id"],"b":"x"}}')).toEqual({ last: undefined, columns: { a: ['id'] } })
  })
})
