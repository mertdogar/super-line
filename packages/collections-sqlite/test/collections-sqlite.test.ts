import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { sqliteCollections } from '@super-line/collections-sqlite'
import { eq, gte, has, isIn, like, ilike, and, neq, not, lt } from '@super-line/core'
import type { CollectionDef, CollectionQuery, CollectionStore } from '@super-line/core'
import { countBySql, countSql, defineTable, snapshotSql } from '../src/sql.js'

import { QUERY_COLLECTIONS, runRowConformance } from '../../core/test/collection-store-conformance.js'

const defs: Record<string, CollectionDef> = {
  messages: { schema: z.object({ id: z.string(), channelId: z.string(), text: z.string(), likes: z.number() }), key: 'id' },
  users: { schema: z.object({ id: z.string(), name: z.string() }), key: 'id' },
  u: { schema: z.object({ id: z.string(), name: z.string() }), key: 'id' },
  // optional AND nullable — planColumns demotes to a JSON column so missing ≠ null survives storage
  m: { schema: z.object({ id: z.string(), tag: z.string().nullable().optional() }), key: 'id' },
  ranked: { schema: z.object({ id: z.string(), rank: z.number().optional() }), key: 'id' },
  flags: { schema: z.object({ id: z.string(), on: z.boolean() }), key: 'id' },
  ...QUERY_COLLECTIONS,
}
const make = (file = ':memory:') => sqliteCollections({ file, collections: defs })

const msg = (id: string, channelId: string, n: number) => ({ id, channelId, text: `m${n}`, likes: n })
const rows = (store: CollectionStore, n: string, query = {}) => store.snapshot(n, query) as ReturnType<typeof msg>[]

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmpFile = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'sl-coll-'))
  dirs.push(d)
  return join(d, 'test.db')
}

// The seam's contract — apply/atomicity/query-IR/rowMeta/relay — is asserted once, for every backend.
runRowConformance('collections-sqlite', { make: () => make(), clustering: 'relay' })

// Below: only what is genuinely sqlite's, not the seam's.

describe('sqliteCollections — snapshot (IR→SQL over typed columns + JS refine)', () => {
  const seed = (store: CollectionStore) =>
    store.apply(
      [
        { op: 'insert', n: 'messages', id: 'a', row: msg('a', 'general', 3) },
        { op: 'insert', n: 'messages', id: 'b', row: msg('b', 'random', 1) },
        { op: 'insert', n: 'messages', id: 'c', row: msg('c', 'general', 2) },
        { op: 'insert', n: 'messages', id: 'd', row: msg('d', 'general', 5) },
      ],
      'o',
    )

  it('compiles in / comparison / and predicates against real columns', () => {
    const store = make()
    seed(store)
    expect(rows(store, 'messages', { filter: isIn('channelId', ['general']) }).map((r) => r.id).sort()).toEqual(['a', 'c', 'd'])
    expect(rows(store, 'messages', { filter: gte('likes', 3) }).map((r) => r.id).sort()).toEqual(['a', 'd'])
    expect(rows(store, 'messages', { filter: and(eq('channelId', 'general'), gte('likes', 3)) }).map((r) => r.id).sort()).toEqual(['a', 'd'])
    store.close?.()
  })

  it('pushes an exact query — filter, ORDER BY, LIMIT and OFFSET — entirely to SQL', () => {
    const store = make()
    seed(store)
    const page = rows(store, 'messages', {
      filter: eq('channelId', 'general'),
      orderBy: [{ field: 'likes', dir: 'desc' }],
      offset: 1,
      limit: 2,
    })
    expect(page.map((r) => r.id)).toEqual(['a', 'c']) // 5(d) skipped by offset, then 3(a), 2(c)
    store.close?.()
  })

  it('sorts missing numbers last on asc and first on desc, like the evaluator', () => {
    const store = make()
    store.apply(
      [
        { op: 'insert', n: 'ranked', id: 'r2', row: { id: 'r2', rank: 2 } },
        { op: 'insert', n: 'ranked', id: 'none', row: { id: 'none' } },
        { op: 'insert', n: 'ranked', id: 'r1', row: { id: 'r1', rank: 1 } },
      ],
      'o',
    )
    const ids = (dir: 'asc' | 'desc') =>
      (store.snapshot('ranked', { orderBy: [{ field: 'rank', dir }] }) as { id: string }[]).map((r) => r.id)
    expect(ids('asc')).toEqual(['r1', 'r2', 'none'])
    expect(ids('desc')).toEqual(['none', 'r2', 'r1'])
    store.close?.()
  })

  it('round-trips booleans through INTEGER storage and filters on them exactly', () => {
    const store = make()
    store.apply(
      [
        { op: 'insert', n: 'flags', id: 'y', row: { id: 'y', on: true } },
        { op: 'insert', n: 'flags', id: 'n', row: { id: 'n', on: false } },
      ],
      'o',
    )
    expect(store.read('flags', 'y')).toEqual({ id: 'y', on: true })
    expect((store.snapshot('flags', { filter: eq('on', true) }) as { id: string }[]).map((r) => r.id)).toEqual(['y'])
    store.close?.()
  })

  it('falls back to a JS scan for like/ilike, preserving case-sensitivity SQLite LIKE would lose', () => {
    const store = make()
    store.apply(
      [
        { op: 'insert', n: 'u', id: '1', row: { id: '1', name: 'Ada Lovelace' } },
        { op: 'insert', n: 'u', id: '2', row: { id: '2', name: 'Alan Turing' } },
      ],
      'o',
    )
    const names = (f: Parameters<CollectionStore['snapshot']>[1]) => (store.snapshot('u', f) as { name: string }[]).map((r) => r.name).sort()
    expect(names({ filter: like('name', 'Ada%') })).toEqual(['Ada Lovelace'])
    expect(names({ filter: like('name', 'ada%') })).toEqual([]) // case-sensitive: no match
    expect(names({ filter: ilike('name', 'ada%') })).toEqual(['Ada Lovelace']) // case-insensitive
    store.close?.()
  })

  it('distinguishes an explicit null from a missing field (JSON-demoted column, JS-exact)', () => {
    const store = make()
    store.apply(
      [
        { op: 'insert', n: 'm', id: 'hasNull', row: { id: 'hasNull', tag: null } },
        { op: 'insert', n: 'm', id: 'missing', row: { id: 'missing' } },
        { op: 'insert', n: 'm', id: 'hasVal', row: { id: 'hasVal', tag: 'x' } },
      ],
      'o',
    )
    expect(store.read('m', 'hasNull')).toEqual({ id: 'hasNull', tag: null })
    expect(store.read('m', 'missing')).toEqual({ id: 'missing' })
    expect((store.snapshot('m', { filter: eq('tag', null) }) as { id: string }[]).map((r) => r.id)).toEqual(['hasNull'])
    expect((store.snapshot('m', { filter: neq('tag', 'x') }) as { id: string }[]).map((r) => r.id).sort()).toEqual(['hasNull', 'missing'])
    store.close?.()
  })
})

describe('snapshotSql — what runs entirely in SQL', () => {
  const t = defineTable('screens', QUERY_COLLECTIONS.screens as Parameters<typeof defineTable>[1])
  const exact = (q: CollectionQuery) => snapshotSql(t, q).exact

  it('pushes text ORDER BY, text ranges, like, ASCII ilike and has, with LIMIT/OFFSET', () => {
    const page = { orderBy: [{ field: 'name', dir: 'asc' as const }], offset: 20, limit: 10 }
    expect(exact(page)).toBe(true)
    expect(exact({ ...page, filter: and(gte('createdAt', '2026-01-01'), lt('createdAt', '2026-02-01')) })).toBe(true)
    expect(exact({ ...page, filter: like('name', 'a*b%') })).toBe(true)
    expect(exact({ ...page, filter: ilike('name', '%lobby screen%') })).toBe(true)
    expect(exact({ ...page, filter: and(eq('channelId', 'c1'), not(has('labels', 'vip')), neq('connectedAt', null)) })).toBe(true)
    expect(snapshotSql(t, page).sql).toMatch(/ORDER BY "name" ASC NULLS LAST LIMIT \? OFFSET \?$/)
  })

  it('only narrows what SQLite would answer differently: `_`, non-ASCII ilike, a has through a dot path', () => {
    expect(exact({ filter: like('name', 'a_b') })).toBe(false)
    expect(exact({ filter: ilike('name', 'café') })).toBe(false)
    expect(exact({ filter: has('labels.0', 'vip') })).toBe(false)
    expect(exact({ filter: like('name', 'café') })).toBe(true) // case-sensitive: GLOB compares it exactly
  })

  it('leaves comparisons on NOT NULL columns bare, so an index serves a range', () => {
    const db = new Database(':memory:')
    const indexed = defineTable('screens', { ...QUERY_COLLECTIONS.screens, indexes: [['createdAt']] } as Parameters<typeof defineTable>[1])
    db.exec(indexed.create)
    for (const index of indexed.indexes) db.exec(index)
    const q = snapshotSql(indexed, { filter: and(gte('createdAt', '2026-01-01'), lt('createdAt', '2026-02-01')) })
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params) as { detail: string }[]
    expect(plan.map((r) => r.detail).join('\n')).toMatch(/USING INDEX col_screens_idx_0/)
    expect(snapshotSql(t, { filter: lt('connectedAt', '2026') }).sql).toMatch(/COALESCE\("connectedAt" < \?, 0\)/) // nullable: kept two-valued
    db.close()
  })

  it('filters a collection stored as one JSON column by its real key column', () => {
    const base = z.object({ id: z.string(), owner: z.string() })
    const union = z.discriminatedUnion('type', [
      base.extend({ type: z.literal('text'), text: z.string() }),
      base.extend({ type: z.literal('count'), count: z.number() }),
    ])
    const shapes = defineTable('shapes', { schema: union, key: 'id' })
    const db = new Database(':memory:')
    db.exec(shapes.create)
    const plan = (filter: CollectionQuery['filter']) => {
      const q = snapshotSql(shapes, { filter })
      return (db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params) as { detail: string }[]).map((r) => r.detail).join('\n')
    }
    expect(plan(eq('id', 'a:1'))).toMatch(/SEARCH .*\(id=\?\)/)
    expect(plan(and(eq('owner', 'o1'), gte('id', 'a:'), lt('id', 'a;')))).toMatch(/SEARCH .*\(id>\? AND id<\?\)/)
    expect(snapshotSql(shapes, { filter: gte('id', 'a:'), orderBy: [{ field: 'id', dir: 'asc' }], limit: 1 }).exact).toBe(true)
    db.close()

    const store = sqliteCollections({ file: ':memory:', collections: { shapes: { schema: union, key: 'id' } } })
    const ids = ['a', 'a:0', 'a:1', 'a:10', 'a;', 'aa:0', 'b:0', 'ü:0']
    store.apply(ids.map((id) => ({ op: 'insert' as const, n: 'shapes', id, row: { id, owner: 'o1', type: 'text', text: id } })), 'o')
    const found = (query: CollectionQuery) => (store.snapshot('shapes', query) as { id: string }[]).map((r) => r.id)
    expect(found({ filter: and(eq('owner', 'o1'), gte('id', 'a:'), lt('id', 'a;')) }).sort()).toEqual(['a:0', 'a:1', 'a:10'])
    expect(found({ filter: neq('id', 'a'), orderBy: [{ field: 'id', dir: 'desc' }], limit: 2 })).toEqual(['ü:0', 'b:0'])
    expect(found({ filter: not(isIn('id', ids.slice(1))) })).toEqual(['a'])
    expect(found({ filter: eq('id', null) })).toEqual([])
  })

  it('binds a long text list as one JSON value when the filter would not fit otherwise', () => {
    const channels = Array.from({ length: 150 }, (_, i) => `c${i}`)
    const filter = and(eq('name', 'n1'), isIn('channelId', channels))
    const packed = snapshotSql(t, { filter, limit: 5 }, 100)
    expect(packed).toMatchObject({ exact: true, params: ['n1', JSON.stringify(channels), 5, 0] })
    expect(countSql(t, filter, 100)?.params).toEqual(['n1', JSON.stringify(channels)])
    expect(countBySql(t, 'name', filter, 100)?.params).toEqual(['n1', JSON.stringify(channels)])
    expect(snapshotSql(t, { filter: isIn('channelId', channels.slice(0, 98)) }, 100).params).toHaveLength(98)
    expect(snapshotSql(t, { filter }).params).toHaveLength(151)
  })

  it('never packs numbers, which JSON text does not carry exactly into SQLite', () => {
    const ranked = defineTable('ranked', defs.ranked as Parameters<typeof defineTable>[1])
    const filter = isIn('rank', Array.from({ length: 150 }, (_, i) => i / 7))
    expect(snapshotSql(ranked, { filter }, 100)).toMatchObject({ exact: false, params: [] })
    expect(countSql(ranked, filter, 100)).toBeNull()
  })

  it('counts in SQL exactly when the filter compiles exactly', () => {
    expect(countSql(t, undefined)?.sql).toBe('SELECT COUNT(*) AS n FROM "col_screens"')
    expect(countSql(t, and(eq('channelId', 'c1'), ilike('name', '%a%')))).not.toBeNull()
    expect(countSql(t, like('name', 'a_b'))).toBeNull()
    expect(countSql(t, has('labels', 'x'), 2)).toBeNull() // over the engine's bind limit
  })

  it('groups in SQL exactly when the filter compiles exactly, top-level fields only', () => {
    expect(countBySql(t, 'channelId', ilike('name', '%a%'))?.sql).toMatch(/GROUP BY "channelId"$/)
    expect(countBySql(t, 'labels', undefined)?.sql).toMatch(/json_each/)
    expect(countBySql(t, 'labels', like('name', 'a_b'))).toBeNull()
    expect(countBySql(t, 'labels.0', undefined)).toBeNull()
  })
})

describe('sqliteCollections — durability', () => {
  it('persists rows across a reopen of the same file', () => {
    const file = tmpFile()
    const s1 = make(file)
    s1.apply([{ op: 'insert', n: 'messages', id: 'a', row: msg('a', 'general', 1) }], 'o')
    s1.close?.()

    const s2 = make(file)
    expect(s2.read('messages', 'a')).toEqual(msg('a', 'general', 1))
    expect(rows(s2, 'messages', { filter: eq('channelId', 'general') }).map((r) => r.id)).toEqual(['a'])
    s2.close?.()
  })
})

describe('sqliteCollections — schema drift (col_meta fingerprint)', () => {
  const notes = (schema: z.ZodTypeAny): Record<string, CollectionDef> => ({ notes: { schema, key: 'id' } })

  it('auto-adds new optional columns and keeps existing rows readable', () => {
    const file = tmpFile()
    const s1 = sqliteCollections({ file, collections: notes(z.object({ id: z.string() })) })
    s1.apply([{ op: 'insert', n: 'notes', id: 'a', row: { id: 'a' } }], 'o')
    s1.close?.()

    const s2 = sqliteCollections({ file, collections: notes(z.object({ id: z.string(), text: z.string().optional() })) })
    expect(s2.read('notes', 'a')).toEqual({ id: 'a' }) // old row: new column reads as absent
    s2.apply([{ op: 'insert', n: 'notes', id: 'b', row: { id: 'b', text: 'hi' } }], 'o')
    expect(s2.read('notes', 'b')).toEqual({ id: 'b', text: 'hi' })
    s2.close?.()
  })

  it('backfills a new nullable field with null, so old rows still validate', () => {
    const file = tmpFile()
    const s1 = sqliteCollections({ file, collections: notes(z.object({ id: z.string() })) })
    s1.apply([{ op: 'insert', n: 'notes', id: 'a', row: { id: 'a' } }], 'o')
    s1.close?.()

    const next = z.object({
      id: z.string(),
      rotation: z.enum(['left', 'right']).nullable(),
      meta: z.object({ a: z.number() }).nullable(),
      note: z.string().nullable(),
    })
    const s2 = sqliteCollections({ file, collections: notes(next) })
    const old = s2.read('notes', 'a')
    expect(old).toEqual({ id: 'a', rotation: null, meta: null, note: null })
    expect(next.safeParse(old).success).toBe(true)
    s2.apply([{ op: 'insert', n: 'notes', id: 'b', row: { id: 'b', rotation: 'left', meta: { a: 1 }, note: null } }], 'o')
    expect(s2.read('notes', 'b')).toEqual({ id: 'b', rotation: 'left', meta: { a: 1 }, note: null })
    s2.close?.()
  })

  it('refuses to boot when a field changes type or a required field is added', () => {
    const file = tmpFile()
    const s1 = sqliteCollections({ file, collections: notes(z.object({ id: z.string(), n: z.number() })) })
    s1.close?.()

    expect(() => sqliteCollections({ file, collections: notes(z.object({ id: z.string(), n: z.string() })) })).toThrow(
      /changed or removed field 'n'/,
    )
    expect(() =>
      sqliteCollections({ file, collections: notes(z.object({ id: z.string(), n: z.number(), req: z.string() })) }),
    ).toThrow(/added required field 'req'/)
  })
})
