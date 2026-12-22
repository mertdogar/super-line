import { describe, expect, it } from 'vitest'
import { digitForView, feedAction, viewForDigit, viewShortcut } from '../src/lib/shortcuts.js'

const all = [
  { id: 'topology', label: 'Topology' },
  { id: 'queues', label: 'Queues' },
  { id: 'feed', label: 'Live feed' },
] as const
const withoutQueues = all.filter((item) => item.id !== 'queues')

describe('view digits', () => {
  it('follow the visible nav', () => {
    expect(viewForDigit(all, '2')).toBe('queues')
    expect(viewForDigit(withoutQueues, '2')).toBe('feed')
    expect(digitForView(withoutQueues, 'feed')).toBe('2')
  })

  it('ignore every other key', () => {
    for (const key of ['0', '4', 'a', '', ' ', '1.0', 'F1']) expect(viewForDigit(all, key)).toBeUndefined()
  })

  it('stop at 9', () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({ id: `v${index + 1}`, label: `View ${index + 1}` }))
    expect(digitForView(ten, 'v9')).toBe('9')
    expect(digitForView(ten, 'v10')).toBeUndefined()
    expect(viewShortcut(ten)).toEqual({ keys: '1–9', label: 'Switch view (View 1 → View 9)' })
  })

  it('describe the visible range', () => {
    expect(viewShortcut(withoutQueues)).toEqual({ keys: '1–2', label: 'Switch view (Topology → Live feed)' })
  })
})

describe('feed keys', () => {
  const key = (name: string, over: Partial<KeyboardEvent> = {}) =>
    ({ key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...over }) as KeyboardEvent
  const inside = (tag: string) => ({ closest: (selector: string) => (selector.split(',').includes(tag) ? {} : null) })

  it('act anywhere on the page', () => {
    expect(['p', 'e', 'j', 'k', 'x'].map((name) => feedAction(key(name), null))).toEqual([
      'pause',
      'errors',
      'next',
      'previous',
      undefined,
    ])
  })

  it('are left alone while typing, in a popover and with a modifier', () => {
    for (const tag of ['input', 'textarea', 'select', '[contenteditable="true"]', '[role="dialog"]'])
      for (const name of ['p', 'e', 'j', 'k']) expect(feedAction(key(name), inside(tag))).toBeUndefined()
    expect(feedAction(key('e', { metaKey: true }), null)).toBeUndefined()
    expect(feedAction(key('p', { shiftKey: true }), null)).toBeUndefined()
  })

  it('work with an event focused, whose Space and Enter are left to unfold it', () => {
    expect(feedAction(key('p'), inside('button'))).toBe('pause')
    expect(feedAction(key('j'), inside('button'))).toBe('next')
    expect(feedAction(key(' '), inside('button'))).toBeUndefined()
    expect(feedAction(key(' '), null)).toBeUndefined()
  })

  it('a held key moves on, but toggles once', () => {
    expect(feedAction(key('j', { repeat: true }), null)).toBe('next')
    expect(feedAction(key('e', { repeat: true }), null)).toBeUndefined()
    expect(feedAction(key('p', { repeat: true }), null)).toBeUndefined()
  })
})
