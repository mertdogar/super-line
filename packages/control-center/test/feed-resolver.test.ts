import { describe, expect, it } from 'vitest'
import type { ConnDescriptor, NodeStat } from '@super-line/core'
import { createFeedResolver, rememberConnections } from '../src/lib/feed-resolver.js'
import type { Directory } from '../src/lib/identity.js'

const linus: ConnDescriptor = {
  id: 'conn-linus',
  role: 'user',
  nodeId: 'node-a',
  nodeName: 'node-1',
  userId: 'user-linus',
  connectedAt: 0,
  rooms: ['lobby'],
  transport: 'websocket',
}
const directory: Directory = new Map([['user-linus', { userId: 'user-linus', displayName: 'Linus' }]])

describe('names in the feed', () => {
  it('keeps the name of a connection after it closed and left the directory', () => {
    const known = rememberConnections(new Map(), [linus], directory)
    const later = rememberConnections(known, [], new Map())
    const resolver = createFeedResolver({ known: later, connections: [], topology: [], directory: new Map() })
    expect(resolver.conn('conn-linus')).toBe(linus)
    expect(resolver.isConnected?.('conn-linus')).toBe(false)
    expect(resolver.userName?.('user-linus')).toBe('Linus')
  })

  it('takes a name that loads after the connection, and a rename', () => {
    let known = rememberConnections(new Map(), [linus], new Map())
    expect(known.get('conn-linus')?.displayName).toBeUndefined()
    known = rememberConnections(known, [linus], directory)
    expect(known.get('conn-linus')?.displayName).toBe('Linus')
    known = rememberConnections(known, [linus], new Map([['user-linus', { userId: 'user-linus', displayName: 'L.' }]]))
    expect(known.get('conn-linus')?.displayName).toBe('L.')
  })

  it('returns the same map when it learned nothing', () => {
    const known = rememberConnections(new Map(), [linus], directory)
    expect(rememberConnections(known, [{ ...linus, rooms: [] }], directory)).toBe(known)
  })

  it('forgets the oldest past its limit, but never one that is still connected', () => {
    const [first, second, third] = ['c1', 'c2', 'c3'].map((id) => ({ ...linus, id })) as [ConnDescriptor, ConnDescriptor, ConnDescriptor]
    const known = rememberConnections(new Map(), [first, second], directory, 2)
    expect([...rememberConnections(known, [first, third], directory, 2).keys()]).toEqual(['c1', 'c3'])
    const all = rememberConnections(known, [first, second, third], directory, 2)
    expect(all.size).toBe(3)
    expect(rememberConnections(all, [first, second, third], directory, 2)).toBe(all)
  })

  it('names a node that has no connections', () => {
    const topology = [{ nodeId: 'node-b', nodeName: 'node-2', connections: 0 }] as unknown as NodeStat[]
    const resolver = createFeedResolver({ known: new Map(), connections: [], topology, directory })
    expect(resolver.nodeName('node-b')).toBe('node-2')
    expect(resolver.nodeName('0123456789')).toBe('01234567')
  })
})
