import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetCredentials,
  recentEndpoints,
  rememberEndpoint,
  saveConnection,
  savedCredentials,
  savedUrl,
} from '../src/lib/saved-connection.js'

const NODE_1 = 'ws://node-1:3000'
const NODE_2 = 'ws://node-2:3000'
const LOGIN = { user: 'ops', password: 'hunter2' }
const NONE = { user: '', password: '' }

let stored: Map<string, string>

beforeEach(() => {
  stored = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
})
afterEach(() => vi.unstubAllGlobals())

const storedText = (): string => JSON.stringify([...stored])

describe('saved credentials', () => {
  it('are not stored unless asked to', () => {
    saveConnection(NODE_1, LOGIN, false)
    expect(savedUrl()).toBe(NODE_1)
    expect(savedCredentials(NODE_1)).toEqual(NONE)
    expect(storedText()).not.toContain('hunter2')
  })

  it('come back for the endpoint they were saved for, and for no other', () => {
    saveConnection(NODE_1, LOGIN, true)
    expect(savedCredentials(`${NODE_1}/`)).toEqual(LOGIN)
    expect(savedCredentials(NODE_2)).toEqual(NONE)
  })

  it('stay with their endpoint while another one is in use', () => {
    saveConnection(NODE_1, LOGIN, true)
    saveConnection(NODE_2, { user: 'guest', password: 'other' }, false)
    expect(savedUrl()).toBe(NODE_2)
    expect(savedCredentials(NODE_2)).toEqual(NONE)
    expect(savedCredentials(NODE_1)).toEqual(LOGIN)
  })

  it('are replaced when they are saved for another endpoint', () => {
    saveConnection(NODE_1, LOGIN, true)
    saveConnection(NODE_2, { user: '', password: 'other' }, true)
    expect(savedCredentials(NODE_2)).toEqual({ user: '', password: 'other' })
    expect(savedCredentials(NODE_1)).toEqual(NONE)
  })

  it('are removed by connecting without them, or by forgetting them', () => {
    saveConnection(NODE_1, LOGIN, true)
    saveConnection(NODE_1, LOGIN, false)
    expect(storedText()).not.toContain('hunter2')

    saveConnection(NODE_1, LOGIN, true)
    forgetCredentials(NODE_2)
    expect(savedCredentials(NODE_1)).toEqual(LOGIN)
    forgetCredentials(NODE_1)
    expect(storedText()).not.toContain('hunter2')
  })

  describe('written by a version that always stored the password', () => {
    beforeEach(() => {
      stored.set('superline.cc.url', NODE_1)
      stored.set('superline.cc.user', 'ops')
      stored.set('superline.cc.password', 'hunter2')
    })

    it('still sign in to the endpoint stored beside them, and to no other', () => {
      expect(savedCredentials(NODE_1)).toEqual(LOGIN)
      expect(savedCredentials(NODE_2)).toEqual(NONE)
    })

    it('do not move to the next endpoint', () => {
      saveConnection(NODE_2, NONE, false)
      expect(savedCredentials(NODE_2)).toEqual(NONE)
      expect(savedCredentials(NODE_1)).toEqual(LOGIN)
    })
  })
})

describe('recent endpoints', () => {
  it('lists the latest first, once each, and keeps five', () => {
    for (const port of [1, 2, 3, 4, 5, 6]) rememberEndpoint(`ws://localhost:${port}`)
    rememberEndpoint('ws://localhost:4/')
    expect(recentEndpoints()).toEqual([
      'ws://localhost:4/',
      'ws://localhost:6',
      'ws://localhost:5',
      'ws://localhost:3',
      'ws://localhost:2',
    ])
  })

  it('leaves out a URL that can hold a credential', () => {
    for (const url of ['ws://ops:hunter2@node-1', 'ws://node-1/?password=hunter2', 'ws://node-1/?token=hunter2', 'ws://node-1/#hunter2'])
      rememberEndpoint(url)
    expect(recentEndpoints()).toEqual([])
    expect(storedText()).not.toContain('hunter2')
  })

  it('is empty when the stored value cannot be used', () => {
    for (const value of ['{', '{}', '[1, "http://node-1", null]']) {
      stored.set('superline.cc.recent', value)
      expect(recentEndpoints()).toEqual([])
    }
  })
})
