import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let lastInputWasKeyboard: () => boolean
let page: EventTarget

const press = (key: string): boolean => page.dispatchEvent(Object.assign(new Event('keydown'), { key }))

beforeEach(async () => {
  page = new EventTarget()
  vi.stubGlobal('window', page)
  vi.resetModules()
  ;({ lastInputWasKeyboard } = await import('../src/lib/input-modality.js'))
})
afterEach(() => vi.unstubAllGlobals())

describe('lastInputWasKeyboard', () => {
  it('is set by a key that activates something, and cleared by the pointer', () => {
    expect(lastInputWasKeyboard()).toBe(false)
    for (const key of ['Enter', ' ']) {
      press(key)
      expect(lastInputWasKeyboard()).toBe(true)
      page.dispatchEvent(new Event('pointerdown'))
      expect(lastInputWasKeyboard()).toBe(false)
    }
  })

  it('is not set by the keys on the way to the address bar, where a link is pasted', () => {
    press('Enter')
    press('Meta')
    press('l')
    expect(lastInputWasKeyboard()).toBe(false)
  })

  it('is cleared when the page loses focus', () => {
    press('Enter')
    page.dispatchEvent(new Event('blur'))
    expect(lastInputWasKeyboard()).toBe(false)
  })
})
