import { describe, expect, it } from 'vitest'
import type { CollectionInfo } from '@super-line/core'
import { collectionFields } from '../src/lib/collection-fields.js'
import {
  buildQuery,
  conditionFilter,
  formatConditions,
  operatorsFor,
  parseConditions,
  parseSort,
  parseSpan,
  toggleSort,
  type Condition,
} from '../src/lib/collection-query.js'

const tasks: CollectionInfo = {
  name: 'tasks',
  key: 'id',
  references: {},
  crdt: false,
  schema: {
    properties: {
      id: { type: 'string' },
      status: { type: 'string', enum: ['todo', 'done'] },
      priority: { type: 'integer' },
      createdAt: { type: 'number' },
      apiToken: { type: 'string' },
    },
  },
}
const fields = collectionFields(tasks)
const NOW = 10_000_000

describe('conditionFilter', () => {
  const filter = (operator: Condition['operator'], value: string, type: Parameters<typeof conditionFilter>[1]) =>
    conditionFilter({ field: 'f', operator, value }, type, NOW)

  it('never sends a number the user did not type', () => {
    expect(filter('gt', '3', 'number')).toEqual({ op: 'gt', field: 'f', value: 3 })
    expect(filter('gt', 'abc', 'number')).toBeUndefined()
    expect(filter('eq', ' ', 'integer')).toBeUndefined()
    expect(filter('within', 'xh', 'datetime')).toBeUndefined()
    expect(filter('after', 'soon', 'datetime')).toBeUndefined()
  })

  it('keeps numeric-looking text as text in a string field, and tries both when the type is unknown', () => {
    expect(filter('eq', '42', 'string')).toEqual({ op: 'eq', field: 'f', value: '42' })
    expect(filter('eq', '42', 'unknown')).toEqual({ op: 'in', field: 'f', values: [42, '42'] })
    expect(filter('neq', '42', 'unknown')).toEqual({ op: 'not', arg: { op: 'in', field: 'f', values: [42, '42'] } })
  })

  it('anchors a time window at the time of the query', () => {
    expect(filter('within', '2h', 'datetime')).toEqual({ op: 'gte', field: 'f', value: NOW - 7_200_000 })
    expect(filter('before', '5000', 'datetime')).toEqual({ op: 'lt', field: 'f', value: 5000 })
  })

  it('looks inside an array', () => {
    expect(filter('has', 'admin', 'array')).toEqual({ op: 'or', args: [{ op: 'has', field: 'f', value: 'admin' }] })
  })
})

describe('operatorsFor', () => {
  it('offers date operators for epoch-ms fields and none for JSON', () => {
    expect(operatorsFor(fields.find((field) => field.name === 'createdAt'))).toEqual(['within', 'after', 'before'])
    expect(operatorsFor({ type: 'json' })).toEqual([])
  })
})

describe('conditions in the route', () => {
  it('round-trips any field name and value', () => {
    const conditions: Condition[] = [
      { field: 'a:b,c', operator: 'contains', value: '50%, "x":y' },
      { field: 'status', operator: 'eq', value: '' },
      { field: 'createdAt', operator: 'within', value: '5h' },
    ]
    expect(parseConditions(formatConditions(conditions, fields))).toEqual(conditions)
    expect(formatConditions([], fields)).toBeUndefined()
  })

  it('leaves out the value of a masked field', () => {
    const param = formatConditions([{ field: 'apiToken', operator: 'eq', value: 'hunter2' }], fields)
    expect(param).not.toContain('hunter2')
    expect(parseConditions(param)).toEqual([{ field: 'apiToken', operator: 'eq', value: '' }])
  })

  it('drops what it cannot read', () => {
    expect(parseConditions('nonsense,a%3AtoString%3A1')).toEqual([])
    expect(parseSpan('5h')).toEqual({ amount: '5', unit: 'h' })
    expect(parseSpan('')).toEqual({ amount: '', unit: 'h' })
  })
})

describe('sort', () => {
  it('reads the route, and falls back to the key for a field that cannot be sorted by', () => {
    expect(parseSort('priority:desc', tasks, fields)).toEqual({ field: 'priority', dir: 'desc' })
    expect(parseSort('apiToken:asc', tasks, fields)).toEqual({ field: 'id', dir: 'asc' })
    expect(parseSort('gone:asc', tasks, fields)).toEqual({ field: 'id', dir: 'asc' })
    expect(parseSort(undefined, tasks, fields)).toEqual({ field: 'id', dir: 'asc' })
  })

  it('toggles, and leaves the default order out of the route', () => {
    expect(toggleSort({ field: 'id', dir: 'asc' }, 'id', tasks)).toBe('id:desc')
    expect(toggleSort({ field: 'id', dir: 'desc' }, 'id', tasks)).toBeUndefined()
    expect(toggleSort({ field: 'id', dir: 'asc' }, 'priority', tasks)).toBe('priority:asc')
  })
})

describe('buildQuery', () => {
  const sort = { field: 'priority', dir: 'desc' } as const

  it('joins the usable conditions, skips a masked field, and breaks ties by key', () => {
    const conditions: Condition[] = [
      { field: 'status', operator: 'eq', value: 'todo' },
      { field: 'priority', operator: 'gt', value: '' },
      { field: 'apiToken', operator: 'contains', value: 'a' },
    ]
    expect(buildQuery(tasks, fields, { conditions, idText: '', sort }, NOW)).toEqual({
      filter: { op: 'eq', field: 'status', value: 'todo' },
      orderBy: [sort, { field: 'id', dir: 'asc' }],
    })
  })

  it('narrows documents by id only', () => {
    const conditions: Condition[] = [{ field: 'title', operator: 'eq', value: 'x' }]
    const byId = { field: 'id', dir: 'asc' } as const
    expect(buildQuery({ ...tasks, crdt: true }, fields, { conditions, idText: 'ab', sort: byId }, NOW)).toEqual({
      filter: { op: 'ilike', field: 'id', pattern: '%ab%' },
      orderBy: [byId],
    })
  })
})
