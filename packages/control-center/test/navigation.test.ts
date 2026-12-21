import { describe, expect, it } from 'vitest'
import {
  formatHighlight,
  formatList,
  formatRoute,
  mergeParams,
  parseHighlight,
  parseList,
  parseRoute,
  routeTo,
} from '../src/lib/navigation.js'

describe('parseRoute', () => {
  it('opens Topology for an empty or unknown hash', () => {
    expect(parseRoute('')).toEqual({ view: 'topology', params: {} })
    expect(parseRoute('#')).toEqual({ view: 'topology', params: {} })
    expect(parseRoute('#/nowhere?conn=a')).toEqual({ view: 'topology', params: {} })
  })

  it('reads the view and its params', () => {
    expect(parseRoute('#/connections?conn=abc')).toEqual({ view: 'connections', params: { conn: 'abc' } })
  })

  it('ignores empty params', () => {
    expect(parseRoute('#/feed?q=&conn=a')).toEqual({ view: 'feed', params: { conn: 'a' } })
  })
})

describe('formatRoute', () => {
  it('drops missing and empty params', () => {
    expect(formatRoute({ view: 'feed' })).toBe('#/feed')
    expect(formatRoute({ view: 'feed', params: { conn: undefined, q: '' } })).toBe('#/feed')
  })

  it('round-trips values that need escaping', () => {
    const route = { view: 'collections' as const, params: { collection: 'users', row: 'a&b=c #1/ü %20,+' } }
    expect(parseRoute(formatRoute(route))).toEqual(route)
  })
})

describe('routeTo', () => {
  it('names the entity each view opens with', () => {
    expect(formatRoute(routeTo.connection('c1'))).toBe('#/connections?conn=c1')
    expect(formatRoute(routeTo.topologyNode('n1'))).toBe('#/topology?node=n1')
    expect(formatRoute(routeTo.topologyConnection('c1'))).toBe('#/topology?conn=c1')
    expect(formatRoute(routeTo.feedForConnection('c1'))).toBe('#/feed?conn=c1')
    expect(formatRoute(routeTo.collection('users'))).toBe('#/collections?collection=users')
    expect(formatRoute(routeTo.collection('users', 'u1'))).toBe('#/collections?collection=users&row=u1')
    expect(formatRoute(routeTo.queueJob('j1'))).toBe('#/queues?job=j1')
    expect(formatRoute(routeTo.contractEntry({ name: 'ping', direction: 'clientToServer', role: 'user' }))).toBe(
      '#/contract?name=ping&direction=clientToServer&role=user',
    )
  })
})

describe('mergeParams', () => {
  it('sets, keeps and removes', () => {
    expect(mergeParams({ conn: 'a', q: 'x' }, { conn: undefined, sort: 'id' })).toEqual({ q: 'x', sort: 'id' })
    expect(mergeParams({ q: 'x' }, { q: '' })).toEqual({})
  })
})

describe('list params', () => {
  it('round-trips values that contain the separator', () => {
    const values = ['msg.request', 'a,b', '50%']
    expect(parseList(formatList(values))).toEqual(values)
  })

  it('reads a missing or damaged list without throwing', () => {
    expect(parseList(undefined)).toEqual([])
    expect(formatList([])).toBeUndefined()
    expect(parseList('ok,%E0%A4%A')).toEqual(['ok', '%E0%A4%A'])
  })
})

describe('highlight param', () => {
  it('round-trips a value with colons', () => {
    const highlight = { kind: 'room' as const, value: 'mp:world:1' }
    expect(parseHighlight(formatHighlight(highlight))).toEqual(highlight)
  })

  it('accepts a role', () => {
    expect(parseHighlight('role:guest')).toEqual({ kind: 'role', value: 'guest' })
  })

  it('rejects an unknown kind', () => {
    expect(parseHighlight('colour:red')).toBeNull()
    expect(parseHighlight(undefined)).toBeNull()
    expect(formatHighlight(null)).toBeUndefined()
  })
})
