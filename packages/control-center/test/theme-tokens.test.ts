import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = new URL('../src/', import.meta.url)
const css = readFileSync(new URL('index.css', source), 'utf8')

type Rgb = [number, number, number]
type Theme = 'dark' | 'light'

const encode = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
const decode = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)

function linearFromOklch(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

function parseColor(value: string): Rgb {
  const oklch = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
  if (oklch) {
    const linear = linearFromOklch(Number(oklch[1]), Number(oklch[2]), Number(oklch[3]))
    return linear.map((channel) => encode(Math.min(1, Math.max(0, channel)))) as Rgb
  }
  const hex = /^#([0-9a-f]{6})$/.exec(value)?.[1]
  if (!hex) throw new Error(`Unreadable color: ${value}`)
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as Rgb
}

const tokens = new Map<string, Record<Theme, string>>()
for (const [, name, light, dark] of css.slice(0, css.indexOf('@theme')).matchAll(
  /--([\w-]+): light-dark\((oklch\([^)]*\)|#[0-9a-f]+), (oklch\([^)]*\)|#[0-9a-f]+)\);/g,
))
  tokens.set(name!, { light: light!, dark: dark! })

/** `destructive/15` is the token at 15% over the surface behind it, as in the Tailwind class. */
function resolve(theme: Theme, spec: string, behind?: Rgb): Rgb {
  const [name, percent] = spec.split('/')
  const token = tokens.get(name!)
  if (!token) throw new Error(`No token --${name}`)
  const color = parseColor(token[theme])
  if (percent === undefined) return color
  const alpha = Number(percent) / 100
  return color.map((channel, index) => channel * alpha + behind![index]! * (1 - alpha)) as Rgb
}

function contrast(first: Rgb, second: Rgb): number {
  const luminance = ([red, green, blue]: Rgb): number =>
    0.2126 * decode(red) + 0.7152 * decode(green) + 0.0722 * decode(blue)
  const [darker, lighter] = [luminance(first), luminance(second)].sort((a, b) => a - b) as [number, number]
  return (lighter + 0.05) / (darker + 0.05)
}

/** The lowest contrast of the pair over the two surfaces everything sits on. */
function lowestContrast(theme: Theme, front: string, back: string): number {
  return Math.min(
    ...['background', 'card'].map((surface) => {
      const surfaceColor = resolve(theme, surface)
      const backColor = back === 'surface' ? surfaceColor : resolve(theme, back, surfaceColor)
      return contrast(resolve(theme, front, backColor), backColor)
    }),
  )
}

const TEXT_PAIRS: [front: string, back: string][] = [
  ['foreground', 'surface'],
  ['foreground/70', 'surface'],
  ['muted-foreground', 'surface'],
  ['primary', 'surface'],
  ['destructive', 'surface'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['muted-foreground', 'popover'],
  ['secondary-foreground', 'secondary'],
  ['muted-foreground', 'muted'],
  ['accent-foreground', 'accent'],
  ['primary-foreground', 'primary'],
  ['primary-foreground', 'primary/90'],
  ['destructive-foreground', 'destructive'],
  ['destructive-foreground', 'destructive/90'],
  ['foreground', 'accent/60'],
  ['muted-foreground', 'accent/60'],
  ['primary', 'accent/60'],
  ['destructive', 'accent/60'],
  ['primary', 'primary/15'],
  ['destructive', 'destructive/10'],
  ['destructive', 'destructive/15'],
  ['destructive', 'destructive/20'],
  ['muted-foreground', 'destructive/15'],
  ['flavor-request', 'flavor-request/13'],
  ['flavor-event', 'flavor-event/13'],
  ['graph-attribution', 'background'],
]

const MARK_PAIRS: [front: string, back: string][] = [
  ['ring', 'surface'],
  ['ring', 'accent'],
  ['input', 'surface'],
  ['primary', 'accent/60'],
  ['destructive', 'accent/60'],
  ['muted-foreground', 'accent/60'],
  ...['wire-websocket', 'wire-http', 'wire-libp2p', 'wire-other', 'role'].map((mark): [string, string] => [mark, 'accent/60']),
  ...[1, 2, 3, 4, 5].map((step): [string, string] => [`heat-${step}`, 'secondary']),
]

/** Dark predates this check and keeps its values. These pairs miss the bar; they may improve, not get worse. */
const DARK_DEBT: Record<string, number> = {
  'destructive on surface': 4.48,
  'destructive-foreground on destructive': 3.8,
  'destructive-foreground on destructive/90': 4.4,
  'destructive on accent/60': 3.83,
  'destructive on destructive/10': 4.12,
  'destructive on destructive/15': 3.91,
  'destructive on destructive/20': 3.68,
  'input on surface': 1.32,
}

describe.each<Theme>(['light', 'dark'])('%s theme contrast', (theme) => {
  const minimum = (pair: string, bar: number): number => (theme === 'dark' ? DARK_DEBT[pair] : undefined) ?? bar

  it.each(TEXT_PAIRS)('text %s on %s', (front, back) => {
    expect(lowestContrast(theme, front, back)).toBeGreaterThanOrEqual(minimum(`${front} on ${back}`, 4.5))
  })

  it.each(MARK_PAIRS)('mark %s on %s', (front, back) => {
    expect(lowestContrast(theme, front, back)).toBeGreaterThanOrEqual(minimum(`${front} on ${back}`, 3))
  })
})

/** FLAVOR_COLORS stays hex until FlavorBadge stops appending hex alpha to it; then use --flavor-* and drop this. */
const HEX_UNTIL_CONVERTED = ['lib/events.ts']

describe('color tokens', () => {
  it('stay inside sRGB in light, so screens show the color that was checked', () => {
    const outside = [...tokens].filter(([, { light }]) => {
      const oklch = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(light)!
      const linear = linearFromOklch(Number(oklch[1]), Number(oklch[2]), Number(oklch[3]))
      return linear.some((channel) => channel < -0.001 || channel > 1.001)
    })
    expect(outside).toEqual([])
  })

  it('are the only source of color in the app', () => {
    const palette =
      /['"`]#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/i
    const offenders = readdirSync(source, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && palette.test(readFileSync(new URL(file, source), 'utf8')))
      .filter((file) => !HEX_UNTIL_CONVERTED.includes(file))
    expect(offenders).toEqual([])
  })
})
