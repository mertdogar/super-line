// The panel: 800x480, one bit per pixel.
export const WIDTH = 800
export const HEIGHT = 480
export const STRIPS = 8
const STRIP_BYTES = (WIDTH / 8) * (HEIGHT / STRIPS)

// RGBA pixels to the panel's bits: rows top to bottom, a byte's high bit its leftmost pixel, 1 for white.
// With `dither`, the brightness a pixel loses or gains by turning black or white is passed to its neighbours
// (Floyd-Steinberg), so a grey area becomes a pattern of dots; without, a pixel is white from half brightness up.
export function toBits(rgba: Uint8ClampedArray, dither: boolean): Uint8Array {
  const gray = new Float32Array(WIDTH * HEIGHT)
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!
  const bits = new Uint8Array((WIDTH / 8) * HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = y * WIDTH + x
      const white = gray[i]! >= 128
      if (white) bits[i >> 3]! |= 0x80 >> (i & 7)
      if (!dither) continue
      const error = gray[i]! - (white ? 255 : 0)
      if (x + 1 < WIDTH) gray[i + 1]! += (error * 7) / 16
      if (y + 1 === HEIGHT) continue
      if (x > 0) gray[i + WIDTH - 1]! += (error * 3) / 16
      gray[i + WIDTH]! += (error * 5) / 16
      if (x + 1 < WIDTH) gray[i + WIDTH + 1]! += error / 16
    }
  }
  return bits
}

// The bits as the server and a board take them: eight strips of 60 rows, each base64.
export function toStrips(bits: Uint8Array): string[] {
  return Array.from({ length: STRIPS }, (_, at) => btoa(String.fromCharCode(...bits.subarray(at * STRIP_BYTES, (at + 1) * STRIP_BYTES))))
}

// The bits as RGBA pixels again, for a preview.
export function toRgba(bits: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let i = 0; i < WIDTH * HEIGHT; i++) rgba.fill(bits[i >> 3]! & (0x80 >> (i & 7)) ? 255 : 0, i * 4, i * 4 + 3)[i * 4 + 3] = 255
  return rgba
}

// The strips of one picture back to its bits.
export function fromStrips(strips: string[]): Uint8Array {
  return Uint8Array.from(strips.map((strip) => atob(strip)).join(''), (char) => char.charCodeAt(0))
}
