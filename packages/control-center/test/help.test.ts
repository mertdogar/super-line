import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { docsUrl, HELP_FIRST_LINK, helpFor, VIEW_HELP } from '../src/lib/help'
import { VIEWS } from '../src/lib/navigation'

const docs = new URL('../../../docs/', import.meta.url)

/** VitePress heading ids, for the plain headings these links use. */
const slug = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')

describe('view help', () => {
  it('covers every view except the help page itself', () => {
    expect(VIEW_HELP.map((help) => help.view).sort()).toEqual(VIEWS.filter((view) => view !== 'resources').sort())
  })

  it('puts the view the reader came from first, and keeps the rest in order', () => {
    const order = helpFor('feed').map((help) => help.view)
    expect(order[0]).toBe('feed')
    expect(order.slice(1)).toEqual(VIEW_HELP.map((help) => help.view).filter((view) => view !== 'feed'))
    expect(helpFor(undefined)).toEqual(VIEW_HELP)
  })

  it('links to pages, and to headings, that the published docs have', () => {
    for (const { path } of [HELP_FIRST_LINK, ...VIEW_HELP.flatMap((help) => help.links)]) {
      const [page, anchor] = path.split('#') as [string, string?]
      const file = new URL(`.${page}${page.endsWith('/') ? 'index' : ''}.md`, docs)
      expect(existsSync(file), path).toBe(true)
      expect(page, 'an internal page is not published').not.toMatch(/^\/(adr|plans|agents)\//)
      if (!anchor) continue
      const headings = [...readFileSync(file, 'utf8').matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading!))
      expect(headings, path).toContain(anchor)
    }
  })

  it('uses the address the docs site is served from', () => {
    const domain = readFileSync(new URL('public/CNAME', docs), 'utf8').trim()
    expect(docsUrl('/start')).toBe(`https://${domain}/start`)
  })
})
