import { describe, expect, it } from 'vitest'
import { digitForView, viewForDigit, viewShortcut } from '../src/lib/shortcuts.js'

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
