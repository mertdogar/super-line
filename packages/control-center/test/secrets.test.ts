import { describe, expect, it } from 'vitest'
import { hideValues, isSecretName, MASK, maskSecrets } from '../src/lib/secrets.js'

describe('secrets', () => {
  it('recognises secret names, but not names that only describe a secret', () => {
    for (const name of ['password', 'passwordHash', 'clientSecret', 'api_key', 'accessToken', 'refreshtoken', 'token', 'x-api-key', 'salt', 'otp', 'Authorization'])
      expect(isSecretName(name), name).toBe(true)
    for (const name of ['id', 'tokenId', 'apiKeyId', 'authId', 'tokenType', 'passwordUpdatedAt', 'pinned', 'monkey', 'keyboard', 'nodeKey', 'tokenizer'])
      expect(isSecretName(name), name).toBe(false)
  })

  it('masks at every depth and leaves amounts, blanks and server-redacted values alone', () => {
    const { row, masked } = maskSecrets({
      id: 'a',
      passwordHash: 'scrypt$1',
      token: null,
      secret: '',
      apiKey: '[Redacted]',
      hasPassword: true,
      maxTokens: 4096,
      input: { headers: [{ authorization: 'Bearer x' }], credentials: { user: 'u' } },
    })
    expect(row).toEqual({
      id: 'a',
      passwordHash: MASK,
      token: null,
      secret: '',
      apiKey: '[Redacted]',
      hasPassword: true,
      maxTokens: 4096,
      input: { headers: [{ authorization: MASK }], credentials: MASK },
    })
    expect(masked).toEqual(['passwordHash', 'authorization', 'credentials'])
  })

  it('masks at any depth below a value that is not an object, and leaves a bare value alone', () => {
    const { row, masked } = maskSecrets({ input: [{ token: 'abc' }, 'plain'], result: 'plain', nothing: undefined })
    expect(row).toEqual({ input: [{ token: MASK }, 'plain'], result: 'plain', nothing: undefined })
    expect(masked).toEqual(['token'])
  })

  it('hides a masked value that an error message repeats, and no other text', () => {
    const { row } = maskSecrets({
      input: { apiKey: 'key-4f9a2c71', note: 'key-4f9a2c71 is old' },
      lastError: { name: 'Error', message: 'Rejected key-4f9a2c71 for the report', attempt: 1 },
    })
    expect(row).toEqual({
      input: { apiKey: MASK, note: 'key-4f9a2c71 is old' },
      lastError: { name: 'Error', message: `Rejected ${MASK} for the report`, attempt: 1 },
    })
  })
})

describe('hideValues', () => {
  it('hides every repetition, the longest value first', () => {
    expect(hideValues('abcd-efgh-1 then abcd-efgh', ['abcd-efgh', 'abcd-efgh-1'])).toBe(`${MASK} then ${MASK}`)
    expect(hideValues('xabcd-efghx', ['abcd-efgh'])).toBe(`x${MASK}x`)
  })

  it('finds the values inside a masked object, numbers included', () => {
    expect(hideValues('user u-83921 with 482913', [{ login: 'u-83921', codes: [482913] }])).toBe(`user ${MASK} with ${MASK}`)
  })

  it('finds a value as JSON writes it, and a bearer token without its scheme', () => {
    expect(hideValues('bad input {"key":"line one\\nline two"}', ['line one\nline two'])).toBe(`bad input {"key":"${MASK}"}`)
    expect(hideValues('expired: 9f8e7d6c5b', ['Bearer 9f8e7d6c5b'])).toBe(`expired: ${MASK}`)
  })

  it('hides a short value only as a whole word', () => {
    expect(hideValues('pin 4821 at 14:48:21, request 948213', ['4821'])).toBe(`pin ${MASK} at 14:48:21, request 948213`)
  })

  it('leaves values that would garble the text: very short ones and everyday words', () => {
    const text = 'a password is required for user 42 at localhost'
    expect(hideValues(text, ['a', '42', 'password', 'user', 'localhost', ''])).toBe(text)
  })

  it('takes a value literally', () => {
    expect(hideValues('axb a.b*c(d', ['a.b*c(d', '$&$&$&$&'])).toBe(`axb ${MASK}`)
  })
})

describe('credentials under any name', () => {
  // made up, in the shape plugin-auth gives them
  const apiKey = `slp_${'Ab3-_9xY'.repeat(5)}abc`
  const signed = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.${'c2ln'.repeat(10)}`
  const sealed = `eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..aXZpdml2aXY.${'Y3Q'.repeat(9)}.dGFn`

  it('are masked in every field, and name the field', () => {
    expect(maskSecrets({ id: 'k1', key: apiKey, value: signed, list: [sealed] })).toMatchObject({
      row: { id: 'k1', key: MASK, value: MASK, list: [MASK] },
      masked: ['key', 'value', 'list'],
    })
  })

  it('are cut out of text around them, and of names', () => {
    const { row, masked } = maskSecrets({
      note: `use ${apiKey}, or ${signed}.`,
      url: `wss://host/?token=${apiKey}&x=1`,
      limits: { [apiKey]: 5 },
      lastError: { name: 'Error', message: `no such key: ${apiKey}` },
    })
    expect(row).toEqual({
      note: `use ${MASK}, or ${MASK}.`,
      url: `wss://host/?token=${MASK}&x=1`,
      limits: { [MASK]: 5 },
      lastError: { name: 'Error', message: `no such key: ${MASK}` },
    })
    expect(masked).toEqual(['note', 'url', 'limits', 'message'])
    expect(hideValues(`leaked ${apiKey}`, [])).toBe(`leaked ${MASK}`)
  })

  it('are not seen in an ordinary key, a prefix, or a word', () => {
    const plain = { key: 'users/42', label: 'slp_ab12…', word: 'eyJ', path: 'a.b.c', hash: 'e3b0c44298fc1c149afbf4c8996fb924' }
    expect(maskSecrets(plain)).toEqual({ row: plain, masked: [], hidden: [] })
  })
})
