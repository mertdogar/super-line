import type { Row } from './collection-fields'

const SECRET_NAME = /passw(or)?d|passphrase|passcode|secret|credential|(api|private|access|signing|encryption)key|token$/
const SECRET_WORDS = new Set(['pwd', 'token', 'tokens', 'jwt', 'salt', 'otp', 'pin', 'cvv', 'cvc', 'cookie', 'cookies', 'bearer', 'authorization'])
const DESCRIBES_A_SECRET = new Set(['id', 'ids', 'at', 'type', 'kind', 'name', 'label', 'count', 'length', 'status', 'policy', 'url'])

/** Whether a field name says its value is a secret. A guess: a secret under a neutral name is not found. */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (DESCRIBES_A_SECRET.has(words.at(-1) ?? '')) return false
  return SECRET_NAME.test(words.join('')) || words.some((word) => SECRET_WORDS.has(word))
}

/** `maxTokens: 4096` is an amount. */
export const isTokenAmount = (name: string, type: string): boolean => (type === 'number' || type === 'integer') && /token/i.test(name)

export const MASK = '••••••'
export const SERVER_REDACTED = '[Redacted]'

const isMaskable = (value: unknown): boolean => {
  if (typeof value === 'string') return value !== '' && value !== SERVER_REDACTED
  if (typeof value === 'number') return true
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0
}

/** Shorter values are too likely to be part of something else. */
const MIN_HIDDEN_LENGTH = 4
/** Shorter values are hidden only as a whole word. */
const MIN_PARTIAL_LENGTH = 8
const EVERYDAY_WORDS = new Set([
  'true', 'false', 'null', 'none', 'undefined', 'default', 'test', 'user', 'admin', 'root', 'guest', 'localhost',
  'password', 'secret', 'token', 'bearer', 'basic',
])

/** What plugin-auth hands out and can be told apart whatever its field is called: an API key, a signed or sealed JWT. */
const CREDENTIAL = 'slp_[\\w-]{16,}|eyJ[\\w-]{8,}(?:\\.[\\w-]*)*\\.[\\w-]+'

/** Text with every credential that shows itself by its form hidden. */
export const hideCredentials = (text: string): string => text.replace(new RegExp(CREDENTIAL, 'g'), MASK)

function textsIn(value: unknown): string[] {
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(textsIn)
  if (typeof value !== 'string' && typeof value !== 'number') return []
  const text = String(value).trim()
  return [text, JSON.stringify(text).slice(1, -1), text.replace(/^(bearer|basic|token)\s+/i, '')]
}

/** Free text with its credentials and every repetition of these masked values hidden, except those that would garble it. */
export function hideValues(text: string, values: readonly unknown[]): string {
  const patterns = [...new Set(values.flatMap(textsIn))]
    .filter((value) => value.length >= MIN_HIDDEN_LENGTH && !EVERYDAY_WORDS.has(value.toLowerCase()))
    .sort((first, second) => second.length - first.length)
    .map((value) => {
      const literal = value.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
      return value.length < MIN_PARTIAL_LENGTH ? `(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])` : literal
    })
  return text.replace(new RegExp([...patterns, CREDENTIAL].join('|'), 'gu'), MASK)
}

const isError = (value: Row): value is Row & { message: string } =>
  typeof value.message === 'string' && ('name' in value || 'code' in value)

export interface MaskedRow {
  row: Row
  /** The names of the fields that were masked. */
  masked: string[]
  /** The values they held. */
  hidden: unknown[]
}

/**
 * A copy of a row with every likely secret replaced by {@link MASK}, at any depth. An error message that repeats
 * one is masked there too. `secretFields` adds top-level fields that hold a secret under a neutral name.
 */
export function maskSecrets(row: Row, secretFields: ReadonlySet<string> = new Set()): MaskedRow {
  const masked = new Set<string>()
  const hidden: unknown[] = []
  const errors: { message: string }[] = []
  const maskObject = (source: Row, parentName?: string, extra?: ReadonlySet<string>): Row => {
    const copy: Row = Object.fromEntries(
      Object.entries(source).map(([name, value]) => {
        const secret = extra?.has(name) || (isSecretName(name) && !isTokenAmount(name, typeof value))
        const shownName = hideCredentials(name)
        if (shownName !== name) masked.add(parentName ?? shownName)
        if (!secret || !isMaskable(value)) return [shownName, maskValue(value, shownName)]
        masked.add(name)
        hidden.push(value)
        return [shownName, MASK]
      }),
    )
    if (isError(copy)) errors.push(copy)
    return copy
  }
  const maskValue = (value: unknown, name: string): unknown => {
    if (typeof value === 'string') {
      const shown = hideCredentials(value)
      if (shown !== value) masked.add(name)
      return shown
    }
    if (Array.isArray(value)) return value.map((item) => maskValue(item, name))
    return typeof value === 'object' && value !== null ? maskObject(value as Row, name) : value
  }
  const maskedRow = maskObject(row, undefined, secretFields)
  if (hidden.length > 0) for (const error of errors) error.message = hideValues(error.message, hidden)
  return { row: maskedRow, masked: [...masked], hidden }
}
