import { describe, expect, it } from 'vitest'
import type { CollectionInfo, InspectorEnvelope, InspectorEvent } from '@super-line/core'
import { MASK } from '../src/lib/secrets.js'
import { eventSearchText, eventSubject, exportCsv, exportJsonl, exportRecord, summarizeEvent } from '../src/lib/events.js'
import { collectionSecrets, maskEvent, maskEventIds } from '../src/lib/feed-secrets.js'

const info = (name: string, key: string, references: Record<string, string> = {}): CollectionInfo => ({ name, key, references, crdt: false })
const secrets = collectionSecrets([info('users', 'id'), info('invites', 'token'), info('uses', 'id', { invite: 'invites' })])
const change = (n: string, id: string, row: unknown): InspectorEvent => ({ type: 'collection.change', n, op: 'update', id, origin: 'server', row })
const writer = { type: 'collection.write', connId: 'c1', role: 'user' } as const

describe('secrets in the feed', () => {
  it('masks a password hash in a row change, and says which field', () => {
    const event = change('users', 'u1', { id: 'u1', name: 'Ada', passwordHash: 'scrypt:abc' })
    expect(maskEvent(event, secrets)).toEqual({
      event: change('users', 'u1', { id: 'u1', name: 'Ada', passwordHash: MASK }),
      masked: ['passwordHash'],
    })
    expect(event).toMatchObject({ row: { passwordHash: 'scrypt:abc' } })
  })

  it('masks every kind of payload at any depth', () => {
    const events: InspectorEvent[] = [
      { type: 'msg.request', connId: 'c1', role: 'user', name: 'signIn', input: { user: { password: 'hunter2' } }, reqId: 1 },
      { type: 'msg.response', connId: 'c1', name: 'signIn', ok: true, output: [{ accessToken: 'hunter2' }], reqId: 1 },
      { type: 'msg.publish', topic: 't', data: { apiKey: 'hunter2' } },
      { type: 'crdt.open', connId: 'c1', n: 'docs', id: 'd', ok: true, snapshot: { secret: 'hunter2' } },
      { ...writer, ops: [{ op: 'insert', n: 'users', id: 'u1', d: { passwordHash: 'hunter2' } }], ok: true },
    ]
    for (const event of events) {
      const result = maskEvent(event, secrets)
      expect(JSON.stringify(result.event)).not.toContain('hunter2')
      expect(result.masked).toHaveLength(1)
    }
  })

  it('masks what a query compares a secret field with', () => {
    const query = {
      filter: { op: 'and', args: [{ op: 'eq', field: 'resetToken', value: 'hunter2' }, { op: 'in', field: 'name', values: ['Ada'] }] },
      limit: 5,
    }
    const event: InspectorEvent = { type: 'collection.sub', connId: 'c1', role: 'user', n: 'users', sid: 1, query, ok: true }
    expect(maskEvent(event, secrets)).toEqual({
      event: {
        ...event,
        query: {
          filter: { op: 'and', args: [{ op: 'eq', field: 'resetToken', value: MASK }, { op: 'in', field: 'name', values: ['Ada'] }] },
          limit: 5,
        },
      },
      masked: ['resetToken'],
    })
  })

  it('masks an id that is itself a secret, in the summary, the search text and the link', () => {
    const event = maskEventIds(change('invites', 'hunter2', { token: 'hunter2' }), secrets)
    expect(summarizeEvent(event)).toBe(`update invites/${MASK} · server`)
    expect(eventSearchText(event)).not.toContain('hunter2')
    expect(eventSubject(event)?.to.params).toEqual({ collection: 'invites', row: undefined })

    const failed: InspectorEvent = {
      ...writer,
      ops: [{ op: 'delete', n: 'invites', id: 'hunter2' }, null],
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Write denied: invites/hunter2' },
    }
    expect(JSON.stringify(maskEventIds(failed, secrets))).not.toContain('hunter2')
    expect(JSON.stringify(maskEvent(failed, secrets).event)).not.toContain('hunter2')
  })

  it('masks a reference to a row whose key is a secret', () => {
    expect(maskEvent(change('uses', 'x', { id: 'x', invite: 'hunter2' }), secrets).masked).toEqual(['invite'])
  })

  it('leaves ordinary ids alone, and hides them all until the collections are known', () => {
    const event = change('users', 'u1', {})
    expect(maskEventIds(event, secrets)).toBe(event)
    expect(maskEventIds(event, collectionSecrets(null))).toMatchObject({ id: MASK })
  })

  it('copes with any payload', () => {
    for (const data of [null, undefined, 'text', 7, [1]]) {
      const event: InspectorEvent = { type: 'msg.publish', topic: 't', data }
      expect(maskEvent(event, secrets)).toEqual({ event, masked: [] })
    }
    expect(maskEvent({ ...writer, ops: 'junk', ok: true }, secrets).event).toMatchObject({ ops: 'junk' })
  })

  it('does not mask env again: the server already did, except for the keys it was told to reveal', () => {
    const event: InspectorEvent = { type: 'env.set', connId: 'c1', nodeId: 'n', env: { apiKey: '•••' } }
    expect(maskEvent(event, secrets)).toEqual({ event, masked: [] })
  })

  it('masks an API key wherever an event carries it, also as an id, a room or a topic', () => {
    const apiKey = `slp_${'Ab3-_9xY'.repeat(5)}abc`
    const events: InspectorEvent[] = [
      { type: 'msg.response', connId: 'c1', name: 'createApiKey', ok: true, output: { id: 'k1', key: apiKey }, reqId: 1 },
      { type: 'msg.response', connId: 'c1', name: 'use', ok: false, error: { code: 'NOT_FOUND', message: `no ${apiKey}` }, reqId: 1 },
      { type: 'room.add', connId: 'c1', room: `key:${apiKey}` },
      { type: 'msg.publish', topic: apiKey, data: apiKey },
      change('users', apiKey, { id: apiKey }),
      { ...writer, ops: [{ op: 'delete', n: 'users', id: apiKey }], ok: false, error: { code: 'FORBIDDEN', message: `users/${apiKey}` } },
      { type: 'collection.sub', connId: 'c1', role: 'user', n: 'users', sid: 1, query: { filter: { op: 'eq', field: 'key', value: apiKey } }, ok: true },
    ]
    for (const event of events) {
      const { event: masked } = maskEvent(event, secrets)
      const record = exportRecord({ event: masked, ts: 0, originNodeId: 'n' }, summarizeEvent(masked), undefined, { conn: () => undefined, nodeName: () => 'n' })
      const listed = maskEventIds(event, secrets)
      const shown = [exportJsonl([record]), exportCsv([record]), summarizeEvent(listed), eventSearchText(listed), JSON.stringify(eventSubject(masked) ?? null)]
      for (const text of shown) expect(text, event.type).not.toContain('slp_')
    }
    expect(eventSubject(maskEvent(events[4]!, secrets).event)?.to.params).toEqual({ collection: 'users', row: undefined })
  })

  it('hides in an error what is masked in the request that failed', () => {
    const request: InspectorEvent = { type: 'msg.request', connId: 'c1', role: 'user', name: 'signIn', input: { password: 'hunter2222' }, reqId: 1 }
    const failed: InspectorEvent = {
      type: 'msg.response', connId: 'c1', name: 'signIn', ok: false, reqId: 1,
      error: { code: 'BAD', message: 'hunter2222 is wrong' },
    }
    expect(maskEvent(failed, secrets, request).event).toMatchObject({ error: { message: `${MASK} is wrong` } })
  })

  it('an export of masked events holds no secret in any format', () => {
    const envelope: InspectorEnvelope = { event: change('users', 'u1', { passwordHash: 'hunter2' }), ts: 0, originNodeId: 'n' }
    const { event } = maskEvent(envelope.event, secrets)
    const record = exportRecord({ ...envelope, event }, summarizeEvent(event), undefined, { conn: () => undefined, nodeName: () => 'n' })
    expect(exportJsonl([record]) + exportCsv([record])).not.toContain('hunter2')
  })
})
