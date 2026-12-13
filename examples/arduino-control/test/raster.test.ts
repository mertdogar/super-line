import { describe, expect, it } from 'vitest'
import { HEIGHT, STRIPS, WIDTH, fromStrips, toBits, toRgba, toStrips } from '../designer/src/raster'

const image = (pixel: (x: number, y: number) => number) => {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) rgba.fill(pixel(x, y), (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4)
  return rgba
}
const whites = (bits: Uint8Array) => bits.reduce((sum, byte) => sum + byte.toString(2).replaceAll('0', '').length, 0)

describe('raster', () => {
  it('packs a pixel into the high bit of its byte, 1 for white', () => {
    const bits = toBits(image((x, y) => (x === 0 && y === 0) || (x === 9 && y === 1) ? 255 : 0), false)
    expect(bits.length).toBe(48_000)
    expect(bits[0]).toBe(0b1000_0000)
    expect(bits[WIDTH / 8 + 1]).toBe(0b0100_0000)
    expect(whites(bits)).toBe(2)
  })

  it('thresholds at half brightness without dithering', () => {
    expect(whites(toBits(image(() => 127), false))).toBe(0)
    expect(whites(toBits(image(() => 128), false))).toBe(WIDTH * HEIGHT)
  })

  it('dithers a grey to the same share of white pixels', () => {
    const share = whites(toBits(image(() => 64), true)) / (WIDTH * HEIGHT)
    expect(share).toBeGreaterThan(0.24)
    expect(share).toBeLessThan(0.26)
  })

  it('leaves pure black and white alone when dithering', () => {
    const bits = toBits(image((x) => (x < 400 ? 0 : 255)), true)
    expect([bits[0], bits[49], bits[50], bits[99]]).toEqual([0, 0, 255, 255])
  })

  it('cuts the bits into strips a board can decode', () => {
    const bits = toBits(image((_, y) => (y >= 60 && y < 120 ? 255 : 0)), false)
    const strips = toStrips(bits)
    expect(strips).toHaveLength(STRIPS)
    for (const strip of strips) expect(strip).toMatch(/^[A-Za-z0-9+/]{8000}$/)
    expect(Buffer.concat(strips.map((strip) => Buffer.from(strip, 'base64'))).equals(Buffer.from(bits))).toBe(true)
    expect(fromStrips(strips)).toEqual(bits)
    expect(strips[1]).toBe('/'.repeat(8000))
  })

  it('turns the bits back into pixels for the preview', () => {
    const rgba = toRgba(toBits(image((x) => (x === 3 ? 255 : 0)), false))
    expect(Array.from(rgba.subarray(0, 4))).toEqual([0, 0, 0, 255])
    expect(Array.from(rgba.subarray(12, 16))).toEqual([255, 255, 255, 255])
  })
})
