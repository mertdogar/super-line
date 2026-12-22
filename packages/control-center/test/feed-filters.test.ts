import { describe, expect, it } from 'vitest'
import { emptyFilters, sizeBytesToSlider, sliderToLatencyFilter, sliderToSizeFilter, latencyMsToSlider } from '../src/lib/events.js'
import { filterParams, filtersFromParams } from '../src/lib/feed-filters.js'
import { formatRoute, mergeParams, parseRoute, routeTo } from '../src/lib/navigation.js'

const throughTheUrl = (patch: Parameters<typeof filterParams>[0]) =>
  filtersFromParams(parseRoute(formatRoute({ view: 'feed', params: filterParams(patch) })).params)

describe('feed filters in the URL', () => {
  it('no params means no filters', () => {
    expect(filtersFromParams({})).toEqual(emptyFilters())
  })

  it('every filter survives the round trip', () => {
    const filters = {
      text: 'send & more',
      conn: 'c-1',
      types: new Set(['msg.request', 'msg.response']),
      nodes: new Set(['node,1']),
      wires: new Set(['http' as const, 'cloudflare' as const]),
      windowMs: 60_000,
      latency: [10, 500] as [number, number],
      size: [1, 2048] as [number, number],
      errorsOnly: true,
    }
    expect(throughTheUrl(filters)).toEqual(filters)
  })

  it('a slider range comes back at the same positions', () => {
    for (const position of [1, 2, 30, 500, 999]) {
      const { latency, size } = throughTheUrl({
        latency: sliderToLatencyFilter(position, 1000),
        size: sliderToSizeFilter(position, 1000),
      })
      expect(Math.round(latencyMsToSlider(latency![0]) * 1000)).toBe(position)
      expect(Math.round(sizeBytesToSlider(size![0]) * 1000)).toBe(position)
    }
  })

  it('reads the link other pages write', () => {
    expect(filtersFromParams(mergeParams({}, routeTo.feedForConnection('c-1').params!)).conn).toBe('c-1')
  })

  it('ignores values a hand-edited link got wrong', () => {
    expect(
      filtersFromParams({ types: 'nope', wires: 'pigeon', window: '3h', latency: 'fast', size: '9-1', errors: '' }),
    ).toEqual(emptyFilters())
  })

  it('a patch only writes the filters it names, and clearing one removes its param', () => {
    expect(filterParams({ errorsOnly: true })).toEqual({ errors: '1' })
    expect(filterParams({ errorsOnly: false, types: new Set() })).toEqual({ errors: undefined, types: undefined })
    const everything = filterParams({ ...emptyFilters(), conn: 'c', errorsOnly: true })
    expect(mergeParams(mergeParams({}, everything), filterParams(emptyFilters()))).toEqual({})
  })
})
