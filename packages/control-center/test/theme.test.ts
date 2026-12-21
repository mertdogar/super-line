import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseTheme, currentTheme, THEME_KEY } from '../src/lib/theme.js'

const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

function stubPage(localStorage: Pick<Storage, 'getItem' | 'setItem'>) {
  const page = { documentElement: { dataset: {} as Record<string, string | undefined> } }
  vi.stubGlobal('document', page)
  vi.stubGlobal('localStorage', localStorage)
  return page.documentElement.dataset
}

function memoryStorage(stored: Record<string, string> = {}) {
  return {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => {
      stored[key] = value
    },
  }
}

const blockedStorage = {
  getItem: (): string => {
    throw new Error('SecurityError')
  },
  setItem: (): void => {
    throw new Error('SecurityError')
  },
}

function runBootstrap(): void {
  const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)?.[1]
  if (!script) throw new Error('index.html has no inline theme script')
  new Function(script)()
}

afterEach(() => vi.unstubAllGlobals())

describe('theme choice', () => {
  it('is dark until something else was chosen', () => {
    stubPage(memoryStorage())
    runBootstrap()
    expect(currentTheme()).toBe('dark')
  })

  it('survives a reload', () => {
    const storage = memoryStorage()
    stubPage(storage)
    chooseTheme('light')
    stubPage(storage)
    runBootstrap()
    expect(currentTheme()).toBe('light')
  })

  it('falls back to dark on a stored value it does not know', () => {
    stubPage(memoryStorage({ [THEME_KEY]: 'sepia' }))
    runBootstrap()
    expect(currentTheme()).toBe('dark')
  })

  it('still applies when localStorage throws', () => {
    stubPage(blockedStorage)
    runBootstrap()
    expect(currentTheme()).toBe('dark')
    chooseTheme('system')
    expect(currentTheme()).toBe('system')
  })

  it('is applied in the head, before the app loads', () => {
    expect(indexHtml.indexOf('<script>')).toBeLessThan(indexHtml.indexOf('</head>'))
  })
})
